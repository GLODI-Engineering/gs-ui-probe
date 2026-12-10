/**
 * Would a press at this point reach this element? Asked of the page (#19).
 *
 * `resolveTarget` decides where to aim from the box the page reports, and
 * #16 made it refuse a box with no area. Some boxes are whole and still
 * cannot be hit: an element clipped to nothing by `clip-path`, or one under a
 * modal, a toast, a drag preview or a loading veil that is still up. The box
 * says nothing about either, so the only instrument is a hit test — the same
 * one the browser is about to run on the press — and that means asking the
 * page.
 *
 * The idea is borrowed from Playwright's actionability check on
 * `locator.click()`; the API is not. This library still makes its own pointer
 * journey, and only asks the page one question before pressing.
 */

import type { BoxLike, HasBoundingBox, Point } from "./geometry.js";

/** What a hit test reports when a press would not reach the target. */
export interface HitMiss {
  /**
   * A short, selector-like description of the element the press would reach
   * — `div#veil.modal`, `div#column` — or `null` when the point reaches no
   * element at all, which is what a point outside the viewport does.
   */
  covering: string | null;
  /**
   * Whether that element contains the target: the target is clipped, hidden
   * or transparent to the pointer at that point, rather than covered by
   * something else.
   */
  contains: boolean;
}

/**
 * A target that can run a function in the page against its own element.
 *
 * A Playwright `Locator` and `ElementHandle` both satisfy this; the hit test
 * only runs for targets that do. This is on the target and not on `PageLike`
 * because the question is about one element — "is what is at this point
 * this element, or inside it" — and only the target can hand the page that
 * element. A `page.evaluate` could not name it, and would run in the main
 * frame where an element inside an iframe is not.
 */
export interface HitTestable extends HasBoundingBox {
  evaluate<R, Arg>(pageFunction: (element: Element, arg: Arg) => R, arg: Arg): Promise<R>;
}

function canHitTest(value: HasBoundingBox): value is HitTestable {
  return typeof (value as Partial<HitTestable>).evaluate === "function";
}

/**
 * What `pressLandsOn` is told about the press: its offset into the box
 * `boundingBox()` reported, that box's size, and the press point itself — all
 * in the top page's viewport.
 */
interface PressAt {
  dx: number;
  dy: number;
  width: number;
  height: number;
  x: number;
  y: number;
}

/**
 * Runs in the page, so it must stand alone: no closure, no imports.
 *
 * The point arrives as an offset into the box `boundingBox()` reported, with
 * that box's size, because that box is in the top page's viewport and
 * `elementFromPoint` works in the element's own frame. The two differ by the
 * frame's position and, when the frame or anything around it is transformed,
 * by a scale as well (#37): a `scale(0.5)` iframe shows a 120 px button as
 * 60 px. So the point is carried in as the same *fraction* of the element's
 * own box, which is right in either, scaled or not. A rotation or a skew is
 * only approximated: both boxes are then the bounding boxes of a turned
 * shape, and the fraction is exact at the centre and nowhere else.
 *
 * Inside an iframe that is only half the question. The frame's own hit test
 * cannot see anything in the documents around it, so a cover over the iframe
 * — a modal in the top page — is invisible to it, while the press, which the
 * top page dispatches, lands on that cover (#32). So after the element's own
 * frame answers, the point is carried out through each enclosing frame and
 * every one of them is asked whether it is still the iframe there. The top
 * page is asked at the press point itself, which needs no arithmetic at all.
 */
function pressLandsOn(element: Element, at: PressAt): HitMiss | null {
  const name = (of: Element): string => {
    let text = of.localName;
    if (of.id) text += `#${of.id}`;
    for (const cls of Array.from(of.classList).slice(0, 3)) text += `.${cls}`;
    return text;
  };
  const missed = (found: Element | null, target: Element): HitMiss => {
    if (!found) return { covering: null, contains: false };
    // A bare `div` says little; its parent usually says what it belongs to.
    let covering = name(found);
    if (!found.id && found.classList.length === 0 && found.parentElement) {
      covering = `${name(found.parentElement)} > ${covering}`;
    }
    return { covering, contains: found.contains(target) };
  };
  // The element's own tree: `document.elementFromPoint` stops at the
  // outermost shadow host, which is never a target inside a shadow root. A
  // shadow root's answer still reaches outside it — a cover in the document
  // around the host comes back as itself.
  const hitIn = (of: Element, x: number, y: number): Element | null => {
    const root = of.getRootNode() as Document | ShadowRoot;
    const scope = typeof root.elementFromPoint === "function" ? root : of.ownerDocument;
    return scope.elementFromPoint(x, y);
  };

  const rect = element.getBoundingClientRect();
  let x = rect.left + (at.dx / at.width) * rect.width;
  let y = rect.top + (at.dy / at.height) * rect.height;
  const found = hitIn(element, x, y);

  // The target or anything inside it — a button's label is the button.
  // `contains` stays within one tree, and that is enough: the tree asked
  // retargets its answer into itself, so a hit inside the target's own shadow
  // root comes back as the target, and one inside a shadow root nested in it
  // comes back as that root's host, which the target contains. The walk used
  // to step from a shadow root to its host as well; measured in #36, the step
  // was only ever taken past every ancestor the target has in its tree, where
  // it could no longer change the answer. `pointer-events: none` needs no
  // rule here: `elementFromPoint` skips such an element, as the press does.
  const inside = found !== null && element.contains(found);
  if (!inside) return missed(found, element);

  // Out through the enclosing frames. `frameElement` is null across an
  // origin boundary, where the page may not look and this check stops. The
  // frame's content starts inside its border and padding. A transform on the
  // frame or around it scales all of that, border and padding included, by
  // the ratio of the box it is drawn in to its own layout size (`offsetWidth`
  // is untransformed). In the top page none of this is needed: the press
  // point is known exactly, and that is where the press goes.
  for (
    let frame = element.ownerDocument.defaultView?.frameElement ?? null;
    frame;
    frame = frame.ownerDocument.defaultView?.frameElement ?? null
  ) {
    const view = frame.ownerDocument.defaultView;
    if (view && view === view.top) {
      x = at.x;
      y = at.y;
    } else {
      const box = frame.getBoundingClientRect();
      const style = view?.getComputedStyle(frame);
      const html = frame as HTMLElement;
      const sx = html.offsetWidth > 0 ? box.width / html.offsetWidth : 1;
      const sy = html.offsetHeight > 0 ? box.height / html.offsetHeight : 1;
      x = box.left + (frame.clientLeft + (parseFloat(style?.paddingLeft ?? "") || 0) + x) * sx;
      y = box.top + (frame.clientTop + (parseFloat(style?.paddingTop ?? "") || 0) + y) * sy;
    }
    const outer = hitIn(frame, x, y);
    // An iframe has no rendered children, so only the frame itself is a hit.
    if (outer !== frame) return missed(outer, frame);
  }
  return null;
}

/**
 * Ask the page whether a press at `point` would reach `element`.
 *
 * `null` means it would, or that there is nothing to ask:
 *
 * - the target cannot run code in the page (a hand-written `HasBoundingBox`),
 * - or `point` is not inside the box — an offset aimed beside the element,
 *   at a position the caller worked out. The box is half-open, like the
 *   browser's own hit testing: `x + width` and `y + height` are the first
 *   pixel past the element, so a point there belongs to whatever is next to
 *   it and is not this check's business. Every anchor, the far edges
 *   included, names a point inside the box (#31), so an anchor without an
 *   offset is always asked.
 */
export async function missedBy(
  element: HasBoundingBox,
  box: BoxLike,
  point: Point,
): Promise<HitMiss | null> {
  if (!canHitTest(element)) return null;
  const dx = point.x - box.x;
  const dy = point.y - box.y;
  if (!(dx >= 0 && dy >= 0 && dx < box.width && dy < box.height)) return null;
  const at: PressAt = { dx, dy, width: box.width, height: box.height, x: point.x, y: point.y };
  return await element.evaluate(pressLandsOn, at);
}

/**
 * A press would land on something other than the target, and still did once
 * the wait for it to clear ran out.
 *
 * Refused rather than noted, for the same reason as `TargetHasNoAreaError`:
 * the press would arrive on another element and be reported as a success,
 * and the assertion that fails is several steps later for no stated reason.
 *
 * Not a `TargetNotVisibleError`. The target is rendered and has a box; what
 * is wrong is in front of it, or clipping it, and the fix is different —
 * wait for, or dismiss, whatever is there.
 */
export class TargetCoveredError extends Error {
  /** What the press would have reached — see `HitMiss.covering`. */
  readonly covering: string | null;
  /** Whether `covering` contains the target, rather than lying over it. */
  readonly contains: boolean;
  /** The viewport point that was tested, unrounded. */
  readonly point: Point;
  /** How long the probe waited for it to clear before refusing: its `coveredWaitMs`. */
  readonly waitedMs: number;

  constructor(label: string, miss: HitMiss, point: Point, waitedMs: number) {
    const at = `(${Math.round(point.x)}, ${Math.round(point.y)})`;
    const waited = waitedMs > 0 ? `, and still would after waiting ${waitedMs} ms` : "";
    let message: string;
    if (miss.covering === null) {
      message =
        `Cannot press on ${label}: a press at ${at} would reach no element${waited}. ` +
        "The point is outside the viewport; this library does not scroll, so bring " +
        "the target into view first.";
    } else if (miss.contains) {
      message =
        `Cannot press on ${label}: a press at ${at} would reach ${miss.covering}, which ` +
        `contains it${waited}. The target is not hit at that point — clipped by ` +
        "`clip-path` or `overflow`, `visibility: hidden`, or `pointer-events: none` — " +
        "so the press would land on its container and be reported as a success.";
    } else {
      message =
        `Cannot press on ${label}: a press at ${at} would reach ${miss.covering}, which ` +
        `covers it${waited}. Wait for it to go, or dismiss it, before acting. To press ` +
        "whatever is at that point regardless, aim at the point rather than the element.";
    }
    super(message);
    this.name = "TargetCoveredError";
    this.covering = miss.covering;
    this.contains = miss.contains;
    this.point = point;
    this.waitedMs = waitedMs;
  }
}
