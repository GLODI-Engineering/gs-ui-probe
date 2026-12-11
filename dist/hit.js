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
function canHitTest(value) {
    return typeof value.evaluate === "function";
}
/**
 * Runs in the page, so it must stand alone: no closure, no imports.
 *
 * `elementFromPoint` works in the element's own frame, and the press point
 * arrives in the top page's viewport. Between the two lies every enclosing
 * iframe: its position, its border and padding, and whatever CSS transform
 * is on it or on anything around it. A `scale(0.5)` iframe shows a 120 px
 * button as 60 px (#37); a `rotate(90deg)` one stands it on end (#44).
 *
 * So each frame's map from its own viewport to the viewport around it is
 * built as an affine `DOMMatrix` (`frameMap`), the maps are composed, and the
 * press point is carried in through the inverse. Where the chain of frames
 * does not reach the top page — across an origin boundary, where
 * `frameElement` is null — there is nothing to compose, and the point is
 * carried in as the same fraction of the element's box as of the box
 * `boundingBox()` reported, which is exact for translations and scales only.
 *
 * Inside an iframe that is only half the question. The frame's own hit test
 * cannot see anything in the documents around it, so a cover over the iframe
 * — a modal in the top page — is invisible to it, while the press, which the
 * top page dispatches, lands on that cover (#32). So after the element's own
 * frame answers, the point is carried out through each enclosing frame by
 * the same maps, and every one of them is asked whether it is still the
 * iframe there. The top page is asked at the press point itself, which needs
 * no arithmetic at all.
 */
function pressLandsOn(element, at) {
    const name = (of) => {
        let text = of.localName;
        if (of.id)
            text += `#${of.id}`;
        for (const cls of Array.from(of.classList).slice(0, 3))
            text += `.${cls}`;
        return text;
    };
    const missed = (found, target) => {
        if (!found)
            return { covering: null, contains: false };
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
    const hitIn = (of, x, y) => {
        const root = of.getRootNode();
        const scope = typeof root.elementFromPoint === "function" ? root : of.ownerDocument;
        return scope.elementFromPoint(x, y);
    };
    // The flat-tree parent: a transform on a slot or a shadow host moves what
    // is drawn inside it, so the walk goes through both.
    const parentOf = (of) => of.assignedSlot ?? of.parentElement ?? of.parentNode?.host ?? null;
    // A frame's viewport into the viewport of the document around it. The
    // linear part is the product of the transforms on the frame and on every
    // ancestor in its document: `transform`, and the `rotate` and `scale`
    // properties, which apply before it. Positions, `translate` and every
    // `transform-origin` only move the result, and that translation is read
    // off the frame's drawn box instead of being reconstructed: the transformed
    // border box's bounding box must be `getBoundingClientRect()`. The frame's
    // content then starts inside its border and padding. Exact for any 2D
    // transform; a perspective is not modelled.
    const frameMap = (frame) => {
        const view = frame.ownerDocument.defaultView;
        let linear = new DOMMatrix();
        for (let at = frame; at && view; at = parentOf(at)) {
            const style = view.getComputedStyle(at);
            // Neither has a box a transform could apply to.
            if (style.display === "contents" || style.display === "inline")
                continue;
            const own = new DOMMatrix();
            if (style.rotate && style.rotate !== "none") {
                const parts = style.rotate.split(/\s+/);
                const angle = parts.pop();
                const axes = { x: "1, 0, 0", y: "0, 1, 0", z: "0, 0, 1" };
                const axis = parts.length === 0 ? axes.z : parts.length === 1 ? axes[parts[0]] : parts.join(", ");
                own.multiplySelf(new DOMMatrix(`rotate3d(${axis}, ${angle})`));
            }
            if (style.scale && style.scale !== "none") {
                const [sx, sy = sx, sz = "1"] = style.scale.split(/\s+/);
                own.multiplySelf(new DOMMatrix(`scale3d(${sx}, ${sy}, ${sz})`));
            }
            if (style.transform && style.transform !== "none") {
                own.multiplySelf(new DOMMatrix(style.transform));
            }
            linear = own.multiply(linear);
        }
        const { a, b, c, d } = linear;
        const html = frame;
        const corners = [
            [0, 0],
            [html.offsetWidth, 0],
            [0, html.offsetHeight],
            [html.offsetWidth, html.offsetHeight],
        ];
        const minX = Math.min(...corners.map(([u, v]) => a * u + c * v));
        const minY = Math.min(...corners.map(([u, v]) => b * u + d * v));
        const box = frame.getBoundingClientRect();
        const style = view?.getComputedStyle(frame);
        const u = frame.clientLeft + (parseFloat(style?.paddingLeft ?? "") || 0);
        const v = frame.clientTop + (parseFloat(style?.paddingTop ?? "") || 0);
        return new DOMMatrix([a, b, c, d, box.left - minX + a * u + c * v, box.top - minY + b * u + d * v]);
    };
    // The enclosing frames, innermost first, and whether they reach the top.
    const frames = [];
    let reachesTop = !element.ownerDocument.defaultView?.frameElement;
    for (let frame = element.ownerDocument.defaultView?.frameElement ?? null; frame; frame = frame.ownerDocument.defaultView?.frameElement ?? null) {
        frames.push(frame);
        const view = frame.ownerDocument.defaultView;
        if (view && view === view.top)
            reachesTop = true;
    }
    const maps = frames.map(frameMap);
    let x;
    let y;
    let inward = new DOMMatrix();
    for (const map of maps)
        inward = map.multiply(inward);
    const point = reachesTop ? inward.inverse().transformPoint({ x: at.x, y: at.y }) : null;
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
        x = point.x;
        y = point.y;
    }
    else {
        // Across an origin boundary, or a frame squashed to nothing.
        const rect = element.getBoundingClientRect();
        x = rect.left + (at.dx / at.width) * rect.width;
        y = rect.top + (at.dy / at.height) * rect.height;
    }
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
    if (!inside)
        return missed(found, element);
    // Out through the enclosing frames, by the same maps. The chain stops where
    // `frameElement` is null, across an origin boundary, where the page may not
    // look. In the top page none of this is needed: the press point is known
    // exactly, and that is where the press goes.
    for (const [index, frame] of frames.entries()) {
        const view = frame.ownerDocument.defaultView;
        if (view && view === view.top) {
            x = at.x;
            y = at.y;
        }
        else {
            const out = maps[index].transformPoint({ x, y });
            x = out.x;
            y = out.y;
        }
        const outer = hitIn(frame, x, y);
        // An iframe has no rendered children, so only the frame itself is a hit.
        if (outer !== frame)
            return missed(outer, frame);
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
export async function missedBy(element, box, point) {
    if (!canHitTest(element))
        return null;
    const dx = point.x - box.x;
    const dy = point.y - box.y;
    if (!(dx >= 0 && dy >= 0 && dx < box.width && dy < box.height))
        return null;
    const at = { dx, dy, width: box.width, height: box.height, x: point.x, y: point.y };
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
    covering;
    /** Whether `covering` contains the target, rather than lying over it. */
    contains;
    /** The viewport point that was tested, unrounded. */
    point;
    /** How long the probe waited for it to clear before refusing: its `coveredWaitMs`. */
    waitedMs;
    constructor(label, miss, point, waitedMs) {
        const at = `(${Math.round(point.x)}, ${Math.round(point.y)})`;
        const waited = waitedMs > 0 ? `, and still would after waiting ${waitedMs} ms` : "";
        let message;
        if (miss.covering === null) {
            message =
                `Cannot press on ${label}: a press at ${at} would reach no element${waited}. ` +
                    "The point is outside the viewport; this library does not scroll, so bring " +
                    "the target into view first.";
        }
        else if (miss.contains) {
            message =
                `Cannot press on ${label}: a press at ${at} would reach ${miss.covering}, which ` +
                    `contains it${waited}. The target is not hit at that point — clipped by ` +
                    "`clip-path` or `overflow`, `visibility: hidden`, or `pointer-events: none` — " +
                    "so the press would land on its container and be reported as a success.";
        }
        else {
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
//# sourceMappingURL=hit.js.map