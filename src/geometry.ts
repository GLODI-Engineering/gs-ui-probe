/**
 * Points, anchors, and turning "that thing on screen" into a coordinate.
 *
 * Everything in this library takes a `Target` rather than a Playwright
 * `Locator`, because the things people point at are not always elements. On
 * a canvas the interesting positions are computed — the tip of a connector,
 * a grid intersection, a spot 30 px right of a node — and a library that
 * only accepts locators pushes all of that back onto the caller as
 * hand-rolled `boundingBox()` arithmetic, which is where the bugs live.
 */

/** A position in page pixels. */
export interface Point {
  x: number;
  y: number;
}

/** Which part of an element's box to aim at. */
export type Anchor =
  | "center"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight";

/** An element's box in page pixels, as Playwright's `boundingBox()` reports it. */
export interface BoxLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Anything with a `boundingBox()` — a Playwright Locator satisfies this. */
export interface HasBoundingBox {
  boundingBox(): Promise<BoxLike | null>;
}

/** An element, a point of its box to aim at, and an offset added after. */
export interface AnchoredTarget {
  element: HasBoundingBox;
  /** Defaults to "center". */
  anchor?: Anchor;
  /** Added after the anchor is resolved. */
  offset?: Partial<Point>;
  /** Shown in traces and errors instead of "<element>". */
  as?: string;
}

/**
 * Anything you can aim at: an element, an anchored element, a fixed point,
 * or a function that works one out when the action runs.
 *
 * The lazy form matters more than it looks. A drag's destination often
 * depends on where the drag started — or on something the drag itself moved
 * — so resolving every target up front would be wrong.
 */
export type Target =
  | HasBoundingBox
  | AnchoredTarget
  | Point
  | (() => Point | Promise<Point>);

/** Whether a target is a plain point (numeric `x` and `y`, no `boundingBox`). */
export function isPoint(value: unknown): value is Point {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Point).x === "number" &&
    typeof (value as Point).y === "number" &&
    !("boundingBox" in value)
  );
}

function isAnchored(value: unknown): value is AnchoredTarget {
  return typeof value === "object" && value !== null && "element" in value;
}

function hasBoundingBox(value: unknown): value is HasBoundingBox {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as HasBoundingBox).boundingBox === "function"
  );
}

/**
 * The point an anchor names within a box.
 *
 * Every anchor names a point *inside* the box, so a press there lands on the
 * element it names. A browser hit-tests a box as half-open — its start is
 * inside, `x + width` is the first pixel of whatever comes next — so the
 * far-edge anchors (`right`, `bottom`, `topRight`, `bottomLeft`,
 * `bottomRight`) aim at the last pixel inside, `x + width - 1` and
 * `y + height - 1`, not at the geometric edge (#31). For a box under two
 * pixels across that would fall before its start, so it is clamped to the
 * start: the far edge of a 1 px or 0.4 px box is its near edge. The near-edge
 * anchors (`top`, `left`, `topLeft`) are the start itself, which is inside.
 *
 * Until 0.5.0 the far edges were `x + width` / `y + height`, and a press there
 * reached the neighbour. To aim beside an element on purpose, add an offset:
 * `{ anchor: "right", offset: { x: 12 } }` is 12 px past the last pixel.
 */
export function anchorPoint(box: BoxLike, anchor: Anchor = "center"): Point {
  const left = box.x;
  const right = Math.max(box.x, box.x + box.width - 1);
  const top = box.y;
  const bottom = Math.max(box.y, box.y + box.height - 1);
  const midX = box.x + box.width / 2;
  const midY = box.y + box.height / 2;

  switch (anchor) {
    case "top":
      return { x: midX, y: top };
    case "bottom":
      return { x: midX, y: bottom };
    case "left":
      return { x: left, y: midY };
    case "right":
      return { x: right, y: midY };
    case "topLeft":
      return { x: left, y: top };
    case "topRight":
      return { x: right, y: top };
    case "bottomLeft":
      return { x: left, y: bottom };
    case "bottomRight":
      return { x: right, y: bottom };
    default:
      return { x: midX, y: midY };
  }
}

/**
 * A target the page has no box for at all, so there is nothing to aim at.
 *
 * `boundingBox()` returned null: the element is not attached to the
 * document, or it is attached but not rendered — `display: none`, a detached
 * subtree, the contents of a `<template>`.
 *
 * A box that exists but encloses no pixel is a different fault with a
 * different fix: that one throws `TargetHasNoAreaError`. This message named
 * it as a third cause of itself until #16, which was impossible — a
 * zero-size element has a box, so it never reached here.
 */
export class TargetNotVisibleError extends Error {
  constructor(
    label: string,
    // Defaulted rather than built from `label` alone so a subclass can give
    // its own wording without reassigning `message` after `super`.
    message = `Cannot aim at ${label}: it has no bounding box. ` +
      "It is probably not attached to the document, or not visible — " +
      "`display: none`, or inside a subtree that is not rendered.",
  ) {
    super(message);
    this.name = "TargetNotVisibleError";
  }
}

/**
 * A target whose box exists but encloses no pixel, so aiming at it would
 * hit something else.
 *
 * ## The rule, and where its edges are
 *
 * A box is refused when either side is zero — and also when a side is
 * negative or not finite, which no browser produces but a hand-written
 * `HasBoundingBox` can. Both sides must be finite and strictly positive.
 *
 * Zero is not a threshold someone picked; it is where Chromium's own hit
 * testing changes its answer. Measured against the browser suite's fixture,
 * for a `div` inside a parent, clicking the centre of its box:
 *
 * | the target | its box | the click lands on |
 * | --- | --- | --- |
 * | `width: 0; height: 0` | `0 x 0` | the parent — refused |
 * | `width: 0; height: 50px` | `0 x 50` | the parent — refused |
 * | `width: 50px; height: 0` | `50 x 0` | the parent — refused |
 * | `transform: scale(0)` on 40 x 40 | `0 x 0` | the parent — refused |
 * | `width: 0.4px; height: 20px` | `0.39 x 20` | the element — allowed |
 *
 * So a sub-pixel box is aimed at, because the fractional coordinate at its
 * centre really is inside it and the browser really does deliver the event
 * there; refusing it would refuse an action that works. One side being zero
 * is enough on its own, because a line has no area to hit however long it
 * is. An element scaled away by a transform needs no separate rule: the box
 * a browser reports is already `0 x 0`.
 *
 * Two things this deliberately does not cover:
 *
 * - A `width: 0` element whose child is visible is not an exception. Aim at
 *   the child, which has a box of its own.
 * - An offset does not excuse it. `{ element, offset: { x: 20 } }` is still
 *   refused, so that the same target does not throw or not depending on an
 *   offset. To aim near a zero-size marker rather than on it, use a function
 *   target that reads the marker's box and returns the point you mean.
 *
 * Only element-derived boxes are checked at all. A bare `Point` or a
 * function target is the caller's own arithmetic and stays unconstrained:
 * aiming where no element is, is half of what this library is for.
 */
export class TargetHasNoAreaError extends TargetNotVisibleError {
  /** The box the page reported, unrounded, for an assertion or a log. */
  readonly box: BoxLike;

  constructor(label: string, box: BoxLike) {
    super(
      label,
      `Cannot aim at ${label}: ${unaimableReason(box) ?? "it has zero size"} ` +
        `(${formatSide(box.width)} x ${formatSide(box.height)}). A box with no area encloses ` +
        "no pixel, so a click aimed at it would land on whatever is painted underneath " +
        "and be reported as a success. If you meant a position near it rather than " +
        "on it, aim at a point, or at a function that reads its box.",
    );
    this.name = "TargetHasNoAreaError";
    this.box = box;
  }
}

/** Rounded for a message; a box side is rarely interesting past two places. */
function formatSide(value: number): string {
  return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : String(value);
}

/** Why a box cannot be aimed at, phrased for a message — or null if it can. */
function unaimableReason(box: BoxLike): string | null {
  if (!Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    return "its box is not a finite rectangle";
  }
  if (box.width < 0 || box.height < 0) return "its box has a negative side";
  if (box.width === 0 || box.height === 0) return "it has zero size";
  return null;
}

/**
 * Whether a box is one this library will aim at — the rule documented on
 * `TargetHasNoAreaError`.
 *
 * Exported because the refusal is a hard failure, and a caller who knows
 * their target may legitimately have no area (a collapsed overlay, a marker
 * element) needs to be able to ask before acting, instead of catching.
 */
export function isAimableBox(box: BoxLike): boolean {
  return unaimableReason(box) === null;
}

/**
 * The point to aim at within a reported box, refusing one with no area.
 *
 * Both element branches of `resolveTarget` go through here, so the check
 * cannot be true of a locator and false of an anchored one.
 */
function aimInBox(box: BoxLike, anchor: Anchor | undefined, label: string): Point {
  if (!isAimableBox(box)) throw new TargetHasNoAreaError(label, box);
  return anchorPoint(box, anchor);
}

/**
 * Resolve a target to a viewport coordinate.
 *
 * Throws rather than return a coordinate it does not believe in:
 * `TargetNotVisibleError` when the page reports no box, and
 * `TargetHasNoAreaError` when it reports one with no area.
 *
 * An action resolves its target before dispatching the events for it, so a
 * refused `click`, `moveTo` or `wheel` leaves the page untouched. `drag` is
 * the exception worth knowing: its destination and waypoints resolve after
 * the press, deliberately, because where a drag ends often depends on what
 * the drag itself moved. A refusal there therefore happens with the button
 * down, and `drag` releases it before the error travels on (#18) — the page
 * is left with a press and a release it did not ask for, which is still far
 * cheaper than a button every later action believes is held.
 *
 * A whole box can still be unhittable — clipped away, or under a cover.
 * That is not decided here, from the box, but by the hit test a press runs
 * against the page just before pressing (`TargetCoveredError`, #19).
 */
export async function resolveTarget(target: Target, label = "target"): Promise<Point> {
  return (await resolveAim(target, label)).point;
}

/**
 * A resolved target, with the element and box it came from when it came from
 * one — what the hit test before a press needs (#19).
 */
export interface Aim {
  point: Point;
  element?: HasBoundingBox;
  box?: BoxLike;
}

/** `resolveTarget`, keeping the element and its box. */
export async function resolveAim(target: Target, label = "target"): Promise<Aim> {
  if (typeof target === "function") {
    return { point: await target() };
  }
  if (isAnchored(target)) {
    const box = await target.element.boundingBox();
    if (!box) throw new TargetNotVisibleError(target.as ?? label);
    const base = aimInBox(box, target.anchor, target.as ?? label);
    return {
      point: { x: base.x + (target.offset?.x ?? 0), y: base.y + (target.offset?.y ?? 0) },
      element: target.element,
      box,
    };
  }
  if (hasBoundingBox(target)) {
    const box = await target.boundingBox();
    if (!box) throw new TargetNotVisibleError(label);
    return { point: aimInBox(box, "center", label), element: target, box };
  }
  if (isPoint(target)) {
    return { point: { x: target.x, y: target.y } };
  }
  throw new TypeError(`Not a target: ${String(target)}`);
}

/** Describe a target for a trace line, without touching the page. */
export function describeTarget(target: Target, fallback = "point"): string {
  if (typeof target === "function") return "computed point";
  if (isAnchored(target)) {
    const anchor = target.anchor && target.anchor !== "center" ? ` ${target.anchor}` : "";
    return `${target.as ?? "element"}${anchor}`;
  }
  if (isPoint(target)) return `(${Math.round(target.x)}, ${Math.round(target.y)})`;
  if (hasBoundingBox(target)) {
    // Playwright locators stringify to something readable; anything else
    // falls back to the label the caller gave.
    const described = String(target);
    return described === "[object Object]" ? fallback : described;
  }
  return fallback;
}

/** The straight-line distance between two points, in pixels. */
export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}
