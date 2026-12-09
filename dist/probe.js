/**
 * `Probe` — do to a page what a person would.
 *
 * Every method takes a `Target` (see geometry.ts), moves the pointer there
 * the way a hand would (see motion.ts), and records what it did (see
 * trace.ts) so a failure three actions later can say how it got there.
 *
 * It knows nothing about any application. Anything application-shaped —
 * "place a component", "wire these two ports" — belongs in a layer above
 * this one, written in terms of these primitives.
 */
import { describeTarget, distance, resolveTarget, } from "./geometry.js";
import { DEFAULT_MAX_STEPS, DEFAULT_STEP_PX, jitter, makeRandom, pathBetween } from "./motion.js";
import { Trace } from "./trace.js";
export class Probe {
    trace;
    page;
    options;
    random;
    cursor = { x: 0, y: 0 };
    constructor(page, options = {}) {
        this.page = page;
        this.options = {
            stepPx: options.stepPx ?? DEFAULT_STEP_PX,
            maxSteps: options.maxSteps ?? DEFAULT_MAX_STEPS,
            settleMs: options.settleMs ?? 60,
            jitterPx: options.jitterPx ?? 0,
            curvePx: options.curvePx ?? 0,
            seed: options.seed ?? 1,
            typeDelayMs: options.typeDelayMs ?? 20,
        };
        this.random = makeRandom(this.options.seed);
        this.trace = new Trace(options.onAction);
    }
    /** A probe like this one, with some options changed. */
    with(options) {
        return new Probe(this.page, { ...this.options, ...options });
    }
    /** Where the pointer is, as far as this probe knows. */
    get position() {
        return { ...this.cursor };
    }
    /** Resolve a target without moving. */
    async pointOf(target) {
        return await resolveTarget(target);
    }
    async moveTo(target) {
        const aim = jitter(await resolveTarget(target), this.options.jitterPx, this.random);
        return await this.trace.record({ kind: "move", to: describeTarget(target), px: Math.round(distance(this.cursor, aim)) }, async () => {
            await this.travel(aim);
            return aim;
        });
    }
    async click(target, options = {}) {
        const button = options.button;
        await this.trace.record({ kind: "click", to: describeTarget(target), ...(button ? { button } : {}) }, async () => {
            const aim = jitter(await resolveTarget(target), this.options.jitterPx, this.random);
            await this.travel(aim);
            await this.withModifiers(options.modifiers ?? [], async () => {
                await this.page.mouse.down({
                    button: options.button ?? "left",
                    clickCount: options.clickCount ?? 1,
                });
                await this.page.mouse.up({
                    button: options.button ?? "left",
                    clickCount: options.clickCount ?? 1,
                });
            });
            await this.settle();
        });
    }
    async doubleClick(target, options = {}) {
        await this.trace.record({ kind: "doubleClick", to: describeTarget(target) }, async () => {
            const aim = jitter(await resolveTarget(target), this.options.jitterPx, this.random);
            await this.travel(aim);
            await this.withModifiers(options.modifiers ?? [], async () => {
                // Two presses with the right clickCount, not two clicks: a UI that
                // listens for `dblclick` never hears it otherwise.
                await this.page.mouse.down({ clickCount: 1 });
                await this.page.mouse.up({ clickCount: 1 });
                await this.page.mouse.down({ clickCount: 2 });
                await this.page.mouse.up({ clickCount: 2 });
            });
            await this.settle();
        });
    }
    async rightClick(target) {
        await this.click(target, { button: "right" });
    }
    /**
     * Press at `from`, travel to `to`, release.
     *
     * The journey is the point. A drag implemented as press-jump-release
     * exercises none of the dragging.
     *
     * The destination and the waypoints resolve *after* the press, on purpose:
     * where a drag ends often depends on what the drag itself moved. So they
     * can fail with the button already down, and the release happens on every
     * exit path for exactly that case — see `withButtonHeld` (#18).
     */
    async drag(from, to, options = {}) {
        await this.trace.record({ kind: "drag", from: describeTarget(from), to: describeTarget(to) }, async () => {
            const start = jitter(await resolveTarget(from), this.options.jitterPx, this.random);
            await this.travel(start);
            await this.withModifiers(options.modifiers ?? [], async () => {
                // Everything between the press and the release is inside the body,
                // so a throw from any of it still releases the button: the
                // waypoints, the destination, the journey, the waits. See
                // `withButtonHeld` for why that matters more than this drag.
                await this.withButtonHeld(options.button ?? "left", async () => {
                    await this.page.waitForTimeout(options.holdMs ?? 40);
                    const via = [];
                    for (const waypoint of options.via ?? [])
                        via.push(await resolveTarget(waypoint));
                    const end = jitter(await resolveTarget(to), this.options.jitterPx, this.random);
                    await this.travel(end, via);
                    await this.page.waitForTimeout(options.dropDelayMs ?? 40);
                });
            });
            await this.settle();
        });
    }
    /** Drag from a target by a pixel offset. */
    async dragBy(from, dx, dy, options = {}) {
        const origin = await resolveTarget(from);
        await this.drag(from, { x: origin.x + dx, y: origin.y + dy }, options);
    }
    /** Rubber-band from one corner to another. */
    async marquee(from, to, options = {}) {
        await this.drag(from, to, options);
    }
    async wheel(target, deltaY, deltaX = 0) {
        await this.trace.record({ kind: "wheel", to: describeTarget(target), px: deltaY }, async () => {
            await this.travel(await resolveTarget(target));
            await this.page.mouse.wheel(deltaX, deltaY);
            await this.settle();
        });
    }
    /**
     * `press("Control+z")`, or a sequence: `press(["Escape", "Enter"])`.
     *
     * A chord's letter is sent as a keyboard sends it: `"Control+Z"` presses
     * `z`, because Shift is not in the chord (#15). See `asKeyboardSends`.
     */
    async press(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const written of list) {
            const key = asKeyboardSends(written);
            await this.trace.record({ kind: "press", key }, async () => {
                await this.page.keyboard.press(key);
                await this.settle();
            });
        }
    }
    async type(text, options = {}) {
        await this.trace.record({ kind: "type", text }, async () => {
            await this.page.keyboard.type(text, {
                delay: options.delayMs ?? this.options.typeDelayMs,
            });
            await this.settle();
        });
    }
    /**
     * Hold modifiers for the duration of `body`, releasing every one of them
     * even if it throws.
     *
     * ## Why a `finally` was not enough
     *
     * A modifier left held is the keyboard's version of the button `#18` was
     * about, and this library is what the rest of the project uses to verify a
     * UI, so it is not cosmetic: the action that failed says so, while every
     * later step of the scenario arrives shifted and quietly reports something
     * other than what it tested. The release loop used to sit in a `finally`,
     * which gets both halves of that wrong (#24):
     *
     * - **A `finally` aborts on the first throw.** Releasing `["Shift",
     *   "Control"]` starts with `Control`; if that `keyboard.up` rejects,
     *   `Shift` is never even attempted. So the release of each modifier is
     *   independent now — `releaseHeld` attempts all of them.
     * - **A throwing `finally` discards the exception in flight.** When `body`
     *   failed *and* the release then failed, the caller used to see the
     *   `keyboard.up` error: no `TargetHasNoAreaError` to branch on, no
     *   message, no `probeAction` annotation. So the failing path swallows a
     *   release failure, exactly as `withButtonHeld` does, and the success
     *   path does not — a release that fails when nothing else did is the only
     *   news there is and propagates.
     *
     * Same shape as `withButtonHeld`, including where the presses sit: a
     * modifier whose `keyboard.down` never landed is not released, because a
     * `keyup` for a `keydown` the page never saw is an event of this library's
     * own invention. The ones already down at that point *are* released — they
     * are held, and that is the damage this method exists to prevent.
     *
     * **If several releases fail**, the caller sees the first failure in
     * release order — the last modifier pressed — after every modifier has
     * been attempted. One call raises one error, and these failures are
     * near-always one cause (a page that closed or navigated) reported several
     * times, so the earliest is the closest witness to it; the later ones are
     * dropped rather than queued behind it.
     */
    async withModifiers(modifiers, body) {
        const held = [];
        try {
            for (const modifier of modifiers) {
                await this.page.keyboard.down(modifier);
                held.push(modifier);
            }
        }
        catch (failure) {
            await this.releaseQuietly(held);
            throw failure;
        }
        let result;
        try {
            result = await body();
        }
        catch (failure) {
            await this.releaseQuietly(held);
            throw failure;
        }
        // Outside the `catch`, so with nothing else wrong a release that fails
        // is reported rather than hidden.
        await this.releaseHeld(held);
        return result;
    }
    /**
     * Release `held` in reverse order, attempting every one of them whatever
     * the others do, and raise the first refusal.
     */
    async releaseHeld(held) {
        let first;
        for (const modifier of [...held].reverse()) {
            try {
                await this.page.keyboard.up(modifier);
            }
            catch (failure) {
                // Boxed rather than compared against `undefined`: a thrown
                // `undefined` is still a failure that happened.
                first ??= { failure };
            }
        }
        if (first)
            throw first.failure;
    }
    /** `releaseHeld`, on a path that already has an error worth more. */
    async releaseQuietly(held) {
        try {
            await this.releaseHeld(held);
        }
        catch {
            // Swallowed on purpose, and only here. Every modifier was still
            // attempted; what is lost is the report of a release that could not
            // happen, which is the smaller half of the story next to the reason
            // the action failed.
        }
    }
    /**
     * Hold a mouse button for the duration of `body`, releasing it even if it
     * throws.
     *
     * ## Why this is not just tidiness
     *
     * A press that is never released does not damage the action that failed —
     * that one throws and says so. It damages every action after it, in a
     * suite that catches the failure and keeps going, or in a runner's retry
     * inside the same page. The browser still believes a button is held, so
     * the next `moveTo` is a drag, the next `click` is a release-then-click,
     * and the UI behaves in a way nothing in the trace explains. The failure
     * that finally gets reported is a later, unrelated one (#18).
     *
     * Two decisions in here, both deliberate:
     *
     * - **The press is outside the `try`.** If `mouse.down` itself fails, no
     *   release is owed: a `mouseup` for a `mousedown` the page never received
     *   is a stray event, and a page that sees one may well start a gesture of
     *   its own.
     * - **The release may not replace the failure.** On the failing path the
     *   release runs inside its own `catch`, so if it throws too — a closed
     *   page, a navigation mid-drag — the caller still sees the original
     *   error, with its class, its message and the `probeAction` annotation
     *   `Trace.record` is about to attach. Releasing is cleanup; the reason
     *   the drag failed is the news.
     *
     * Only `drag` needs it, and so only `drag` uses it. `click` and
     * `doubleClick` have nothing between their press and their release but
     * each other — no target to resolve, no journey to travel — so there is no
     * window for a third party to throw in, and wrapping them would only hide
     * the `clickCount` they pass to both calls.
     */
    async withButtonHeld(button, body) {
        await this.page.mouse.down({ button });
        let result;
        try {
            result = await body();
        }
        catch (failure) {
            try {
                await this.page.mouse.up({ button });
            }
            catch {
                // Swallowed on purpose, and only here: see above. A page that cannot
                // release the button is a page whose own failure is the smaller
                // half of the story.
            }
            throw failure;
        }
        // The success path releases outside the `catch`, so a release that fails
        // when nothing else did is a real failure and propagates.
        await this.page.mouse.up({ button });
        return result;
    }
    /** Pause, the way a person pauses between actions. */
    async settle(ms) {
        await this.page.waitForTimeout(ms ?? this.options.settleMs);
    }
    async travel(to, via = []) {
        const path = pathBetween(this.cursor, to, {
            stepPx: this.options.stepPx,
            maxSteps: this.options.maxSteps,
            curvePx: this.options.curvePx,
            random: this.random,
            via,
        });
        for (const point of path) {
            await this.page.mouse.move(point.x, point.y);
        }
        this.cursor = to;
    }
}
/**
 * A chord as a physical keyboard would send it (#15).
 *
 * Playwright takes the segment after a chord's last `+` verbatim, and an
 * upper-case letter there is the *character* `Z`: `"Control+Z"` reaches the
 * page as `key: "Z"` with `shiftKey: false`, a pair no keyboard produces, so
 * a handler testing `event.key === "z"` never fires. A person's Ctrl+Z is
 * `"z"`; only Ctrl+Shift+Z is `"Z"`, and Playwright already produces that
 * from `"Control+Shift+Z"` or `"Control+Shift+z"`.
 *
 * So the final segment is lower-cased when it is a single letter `A`–`Z`
 * and `Shift` is not among the chord's other segments. Everything else —
 * a lone key (`"Z"` is not a chord), a named key (`"Enter"`, `"F5"`), a
 * non-letter (`"+"`, `"!"`) — is forwarded untouched. The split mirrors
 * Playwright's own: a `+` that starts a segment is the key, not a separator,
 * so `"Control++"` is Control and `+`.
 */
function asKeyboardSends(chord) {
    const segments = [];
    let building = "";
    for (const char of chord) {
        if (char === "+" && building) {
            segments.push(building);
            building = "";
        }
        else {
            building += char;
        }
    }
    segments.push(building);
    const key = segments.at(-1) ?? "";
    const held = segments.slice(0, -1);
    if (held.length === 0 || held.includes("Shift") || !/^[A-Z]$/.test(key))
        return chord;
    return chord.slice(0, -1) + key.toLowerCase();
}
//# sourceMappingURL=probe.js.map