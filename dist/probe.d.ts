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
import { type Point, type Target } from "./geometry.js";
import { type Action, Trace } from "./trace.js";
export type MouseButton = "left" | "right" | "middle";
export type Modifier = "Alt" | "Control" | "Meta" | "Shift";
/** The slice of Playwright's `Page` this library actually uses. */
export interface PageLike {
    mouse: {
        move(x: number, y: number, options?: {
            steps?: number;
        }): Promise<void>;
        down(options?: {
            button?: MouseButton;
            clickCount?: number;
        }): Promise<void>;
        up(options?: {
            button?: MouseButton;
            clickCount?: number;
        }): Promise<void>;
        wheel(deltaX: number, deltaY: number): Promise<void>;
    };
    keyboard: {
        press(key: string, options?: {
            delay?: number;
        }): Promise<void>;
        down(key: string): Promise<void>;
        up(key: string): Promise<void>;
        type(text: string, options?: {
            delay?: number;
        }): Promise<void>;
        insertText(text: string): Promise<void>;
    };
    waitForTimeout(ms: number): Promise<void>;
}
export interface ProbeOptions {
    /** Roughly how far the pointer travels between move events. Default 24. */
    stepPx?: number;
    /** Hard cap on move events per leg. Default 120. */
    maxSteps?: number;
    /**
     * Pause after each action, letting the app react. Default 60 ms.
     *
     * It is a settle, not a sleep-and-hope: assertions still have to wait for
     * what they are asserting. This exists because a burst of actions with no
     * gap at all is the one thing a person never does, and it hides ordering
     * bugs that appear the moment a real user is slower than the event loop.
     */
    settleMs?: number;
    /**
     * How far off a target the pointer may land, in pixels. Default 0.
     *
     * Raise it to find hit targets that are smaller than they look. Keep it
     * below the real tolerance of what you are aiming at, or you are testing
     * the jitter rather than the UI.
     */
    jitterPx?: number;
    /** Sideways wander on a drag path. Default 0. */
    curvePx?: number;
    /** Makes jitter and curvature reproducible. Default 1. */
    seed?: number;
    /** Delay between keystrokes when typing. Default 20 ms. */
    typeDelayMs?: number;
    /** Called with each action as it is recorded. */
    onAction?: (action: Action) => void;
}
export interface DragOptions {
    button?: MouseButton;
    modifiers?: Modifier[];
    /** Points the drag must pass through, in order. */
    via?: Target[];
    /**
     * Pause after pressing, before moving. Default 40 ms.
     *
     * Some UI only begins a drag after the pointer has been held still for a
     * moment, or needs a frame to set up a preview. Pressing and moving in
     * the same tick skips that and the drag silently does nothing.
     */
    holdMs?: number;
    /** Pause before releasing, so a drop target can register the hover. */
    dropDelayMs?: number;
}
export interface ClickOptions {
    button?: MouseButton;
    modifiers?: Modifier[];
    clickCount?: number;
}
export declare class Probe {
    readonly trace: Trace;
    private readonly page;
    private readonly options;
    private readonly random;
    private cursor;
    constructor(page: PageLike, options?: ProbeOptions);
    /** A probe like this one, with some options changed. */
    with(options: ProbeOptions): Probe;
    /** Where the pointer is, as far as this probe knows. */
    get position(): Point;
    /** Resolve a target without moving. */
    pointOf(target: Target): Promise<Point>;
    moveTo(target: Target): Promise<Point>;
    click(target: Target, options?: ClickOptions): Promise<void>;
    doubleClick(target: Target, options?: ClickOptions): Promise<void>;
    rightClick(target: Target): Promise<void>;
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
    drag(from: Target, to: Target, options?: DragOptions): Promise<void>;
    /** Drag from a target by a pixel offset. */
    dragBy(from: Target, dx: number, dy: number, options?: DragOptions): Promise<void>;
    /** Rubber-band from one corner to another. */
    marquee(from: Target, to: Target, options?: DragOptions): Promise<void>;
    wheel(target: Target, deltaY: number, deltaX?: number): Promise<void>;
    /**
     * `press("Control+z")`, or a sequence: `press(["Escape", "Enter"])`.
     *
     * A chord's letter is sent as a keyboard sends it: `"Control+Z"` presses
     * `z`, because Shift is not in the chord (#15). See `asKeyboardSends`.
     */
    press(keys: string | string[]): Promise<void>;
    type(text: string, options?: {
        delayMs?: number;
    }): Promise<void>;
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
    withModifiers<T>(modifiers: Modifier[], body: () => Promise<T>): Promise<T>;
    /**
     * Release `held` in reverse order, attempting every one of them whatever
     * the others do, and raise the first refusal.
     */
    private releaseHeld;
    /** `releaseHeld`, on a path that already has an error worth more. */
    private releaseQuietly;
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
    private withButtonHeld;
    /** Pause, the way a person pauses between actions. */
    settle(ms?: number): Promise<void>;
    private travel;
}
//# sourceMappingURL=probe.d.ts.map