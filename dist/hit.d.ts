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
export declare function missedBy(element: HasBoundingBox, box: BoxLike, point: Point): Promise<HitMiss | null>;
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
export declare class TargetCoveredError extends Error {
    /** What the press would have reached — see `HitMiss.covering`. */
    readonly covering: string | null;
    /** Whether `covering` contains the target, rather than lying over it. */
    readonly contains: boolean;
    /** The viewport point that was tested, unrounded. */
    readonly point: Point;
    /** How long the probe waited for it to clear before refusing: its `coveredWaitMs`. */
    readonly waitedMs: number;
    constructor(label: string, miss: HitMiss, point: Point, waitedMs: number);
}
//# sourceMappingURL=hit.d.ts.map