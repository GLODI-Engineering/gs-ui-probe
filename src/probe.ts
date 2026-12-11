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

import {
  type Point,
  type Target,
  describeTarget,
  distance,
  resolveAim,
  resolveTarget,
} from "./geometry.js";
import { TargetCoveredError, missedBy } from "./hit.js";
import { DEFAULT_MAX_STEPS, DEFAULT_STEP_PX, jitter, makeRandom, pathBetween } from "./motion.js";
import { type Action, Trace } from "./trace.js";

/**
 * How long a press waits for a cover over its target to clear, by default.
 *
 * Long enough to outlast the transient covers a UI puts up between two
 * actions — a modal or a menu fading out, a toast sliding away, a loading
 * veil lifting — which take 150–500 ms in the usual design systems, with
 * about three times the longest of those to spare on a slow CI runner.
 * Short enough that a cover which is not going away is reported while the
 * step that met it is still the obvious suspect. It is only ever spent on a press that would
 * otherwise land on something else; an uncovered target costs one round trip
 * and no wait at all.
 */
export const DEFAULT_COVERED_WAIT_MS = 1500;

/** How often a covered target is asked again while waiting. */
export const COVERED_POLL_MS = 50;

/** A mouse button, as Playwright names it. */
export type MouseButton = "left" | "right" | "middle";
/** A modifier key held around a press: see `Probe.withModifiers`. */
export type Modifier = "Alt" | "Control" | "Meta" | "Shift";

/** The slice of Playwright's `Page` this library actually uses. */
export interface PageLike {
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>;
    down(options?: { button?: MouseButton; clickCount?: number }): Promise<void>;
    up(options?: { button?: MouseButton; clickCount?: number }): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  keyboard: {
    press(key: string, options?: { delay?: number }): Promise<void>;
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
    type(text: string, options?: { delay?: number }): Promise<void>;
    insertText(text: string): Promise<void>;
  };
  waitForTimeout(ms: number): Promise<void>;
}

/** How a `Probe` moves, pauses and types; every field is optional. */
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
  /**
   * How long a press waits for whatever covers its target to clear before it
   * is refused with `TargetCoveredError`. Default 1500 ms; see
   * `DEFAULT_COVERED_WAIT_MS` for why. `0` asks once and refuses at once.
   *
   * There is no setting that turns the check off: a press that lands on
   * another element and reports success is the one outcome ruled out (#19).
   * To press whatever is at a position, aim at the position.
   */
  coveredWaitMs?: number;
  /** Called with each action as it is recorded. */
  onAction?: (action: Action) => void;
}

/** How `drag`, `dragBy` and `marquee` press, hold and release. */
export interface DragOptions {
  /** The button held for the drag. Default `"left"`. */
  button?: MouseButton;
  /** Modifier keys held from before the press until after the release. */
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
  /** Pause before releasing, so a drop target can register the hover. Default 40 ms. */
  dropDelayMs?: number;
}

/** How `click` presses. `doubleClick` reads only `modifiers`. */
export interface ClickOptions {
  /** The button pressed. Default `"left"`. */
  button?: MouseButton;
  /** Modifier keys held around the press, all released even if it fails. */
  modifiers?: Modifier[];
  /** The `detail` the press reports. Default 1; use `doubleClick` for a real double-click. */
  clickCount?: number;
}

/**
 * Drives a page the way a person does: travels to each target, then presses, drags or types.
 *
 * Wraps a Playwright `Page` (anything satisfying `PageLike`). Every action is recorded on
 * `trace`, and a failing action throws its own error with that history attached.
 */
export class Probe {
  /** Every action this probe has taken, in order; attached to the error of a failing one. */
  readonly trace: Trace;
  private readonly page: PageLike;
  private readonly options: Required<Omit<ProbeOptions, "onAction">>;
  private readonly random: () => number;
  private cursor: Point = { x: 0, y: 0 };

  constructor(page: PageLike, options: ProbeOptions = {}) {
    this.page = page;
    this.options = {
      stepPx: options.stepPx ?? DEFAULT_STEP_PX,
      maxSteps: options.maxSteps ?? DEFAULT_MAX_STEPS,
      settleMs: options.settleMs ?? 60,
      jitterPx: options.jitterPx ?? 0,
      curvePx: options.curvePx ?? 0,
      seed: options.seed ?? 1,
      typeDelayMs: options.typeDelayMs ?? 20,
      coveredWaitMs: options.coveredWaitMs ?? DEFAULT_COVERED_WAIT_MS,
    };
    this.random = makeRandom(this.options.seed);
    this.trace = new Trace(options.onAction);
  }

  /**
   * A probe like this one, with some options changed; the original is untouched.
   *
   * The variant starts its own, empty `trace`, restarts the seeded random stream from `seed`,
   * and does not inherit `onAction`: pass it again if the variant should report too.
   */
  with(options: ProbeOptions): Probe {
    return new Probe(this.page, { ...this.options, ...options });
  }

  /** Where the pointer is, as far as this probe knows. */
  get position(): Point {
    return { ...this.cursor };
  }

  /** Resolve a target without moving. */
  async pointOf(target: Target): Promise<Point> {
    return await resolveTarget(target);
  }

  /**
   * Travel to `target` without pressing.
   *
   * Recorded before the target is resolved, like every other action, so a
   * refusal leaves a `move to … <-- FAILED` line and the error carries
   * `probeAction` and the trace (#22). The distance is only known once the
   * target is a coordinate, so it is added to the recorded line then: a move
   * that succeeds reads `move to X (120px)`, a refused one has no distance,
   * and `onAction`, which is called as the move starts, is called before the
   * distance is known.
   */
  async moveTo(target: Target): Promise<Point> {
    const action: Extract<Action, { kind: "move" }> = { kind: "move", to: describeTarget(target) };
    return await this.trace.record(action, async () => {
      const aim = jitter(await resolveTarget(target), this.options.jitterPx, this.random);
      action.px = Math.round(distance(this.cursor, aim));
      await this.travel(aim);
      return aim;
    });
  }

  /** Travel to `target` and click it, once its hit test passes. */
  async click(target: Target, options: ClickOptions = {}): Promise<void> {
    const button = options.button;
    await this.trace.record(
      { kind: "click", to: describeTarget(target), ...(button ? { button } : {}) },
      async () => {
        await this.reachToPress(target);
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
      },
    );
  }

  /**
   * A real double-click, not two clicks: one `dblclick` with `detail: 2`, which a UI listening
   * for `dblclick` hears and two independent clicks never produce.
   */
  async doubleClick(target: Target, options: ClickOptions = {}): Promise<void> {
    await this.trace.record({ kind: "doubleClick", to: describeTarget(target) }, async () => {
      await this.reachToPress(target);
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

  /** `click` with the right button. */
  async rightClick(target: Target): Promise<void> {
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
  async drag(from: Target, to: Target, options: DragOptions = {}): Promise<void> {
    const action: Action = { kind: "drag", from: describeTarget(from), to: describeTarget(to) };
    await this.trace.record(action, () => this.dragAlong(from, to, options));
  }

  /**
   * Drag from a target by a pixel offset.
   *
   * The offset is from where `from` is *before* the press, so `from` is
   * resolved first — inside the recorded action, so a refusal there is a
   * failed `drag` line with the trace on the error, as for `drag` (#22). The
   * line names the offset until the destination is known, `drag X -> by (60,
   * -20)`, and the point it resolved to after: `drag X -> (200, 100)`.
   */
  async dragBy(from: Target, dx: number, dy: number, options: DragOptions = {}): Promise<void> {
    const action: Extract<Action, { kind: "drag" }> = {
      kind: "drag",
      from: describeTarget(from),
      to: `by (${dx}, ${dy})`,
    };
    await this.trace.record(action, async () => {
      const origin = await resolveTarget(from);
      const to = { x: origin.x + dx, y: origin.y + dy };
      action.to = describeTarget(to);
      await this.dragAlong(from, to, options);
    });
  }

  /** The body of `drag` and `dragBy`, run inside the action they record. */
  private async dragAlong(from: Target, to: Target, options: DragOptions): Promise<void> {
    // The start is hit-tested like a click — a press there that lands on
    // a cover drags the cover. The destination is not: see
    // `reachToPress`.
    await this.reachToPress(from);

    await this.withModifiers(options.modifiers ?? [], async () => {
      // Everything between the press and the release is inside the body,
      // so a throw from any of it still releases the button: the
      // waypoints, the destination, the journey, the waits. See
      // `withButtonHeld` for why that matters more than this drag.
      await this.withButtonHeld(options.button ?? "left", async () => {
        await this.page.waitForTimeout(options.holdMs ?? 40);

        const via: Point[] = [];
        for (const waypoint of options.via ?? []) via.push(await resolveTarget(waypoint));
        const end = jitter(await resolveTarget(to), this.options.jitterPx, this.random);

        await this.travel(end, via);
        await this.page.waitForTimeout(options.dropDelayMs ?? 40);
      });
    });
    await this.settle();
  }

  /** Rubber-band from one corner to another. */
  async marquee(from: Target, to: Target, options: DragOptions = {}): Promise<void> {
    await this.drag(from, to, options);
  }

  /** Travel to `target`, then scroll the wheel by `deltaY` (and `deltaX`, default 0) pixels. */
  async wheel(target: Target, deltaY: number, deltaX = 0): Promise<void> {
    await this.trace.record({ kind: "wheel", to: describeTarget(target), px: deltaY }, async () => {
      await this.travel(await resolveTarget(target));
      await this.page.mouse.wheel(deltaX, deltaY);
      await this.settle();
    });
  }

  /**
   * `press("Control+z")`, or a sequence: `press(["Escape", "Enter"])`.
   *
   * Keys are sent as a US keyboard sends them: `"Control+Z"` presses `z`,
   * because Shift is not in the chord (#15); a lone `"Z"` presses `Shift+Z`,
   * because a capital is typed with Shift held (#28); and `"!"` presses
   * `Shift+!`, because a US keyboard shifts it (#40). See `asKeyboardSends`.
   */
  async press(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const written of list) {
      const key = asKeyboardSends(written);
      await this.trace.record({ kind: "press", key }, async () => {
        await this.page.keyboard.press(key);
        await this.settle();
      });
    }
  }

  /**
   * Type `text` one keystroke at a time, as a US keyboard types it.
   *
   * Every character a US keyboard shifts — the capitals `A`–`Z` (#28) and
   * `~!@#$%^&*()_+{}|:"<>?` (#40) — is typed with Shift held around it: a
   * `Shift` keydown, the character with `shiftKey: true`, the `Shift` keyup.
   * Playwright on its own sends them with Shift up, a keystroke no keyboard
   * produces, though it already sends the US key code (`!` is `Digit1`).
   * Everything else goes to Playwright's `type` unchanged, in runs between
   * the shifted characters; its `delay` is the pause inside each keystroke,
   * so `press("Shift+H", { delay })` keeps the same timing.
   */
  async type(text: string, options: { delayMs?: number } = {}): Promise<void> {
    const delay = options.delayMs ?? this.options.typeDelayMs;
    await this.trace.record({ kind: "type", text }, async () => {
      for (const run of text.match(US_SHIFTED_RUNS) ?? []) {
        if (isUsShifted(run)) {
          await this.page.keyboard.press(`Shift+${run}`, { delay });
        } else {
          await this.page.keyboard.type(run, { delay });
        }
      }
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
  async withModifiers<T>(modifiers: Modifier[], body: () => Promise<T>): Promise<T> {
    const held: Modifier[] = [];
    try {
      for (const modifier of modifiers) {
        await this.page.keyboard.down(modifier);
        held.push(modifier);
      }
    } catch (failure) {
      await this.releaseQuietly(held);
      throw failure;
    }

    let result: T;
    try {
      result = await body();
    } catch (failure) {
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
  private async releaseHeld(held: Modifier[]): Promise<void> {
    let first: { failure: unknown } | undefined;
    for (const modifier of [...held].reverse()) {
      try {
        await this.page.keyboard.up(modifier);
      } catch (failure) {
        // Boxed rather than compared against `undefined`: a thrown
        // `undefined` is still a failure that happened.
        first ??= { failure };
      }
    }
    if (first) throw first.failure;
  }

  /** `releaseHeld`, on a path that already has an error worth more. */
  private async releaseQuietly(held: Modifier[]): Promise<void> {
    try {
      await this.releaseHeld(held);
    } catch {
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
  private async withButtonHeld<T>(button: MouseButton, body: () => Promise<T>): Promise<T> {
    await this.page.mouse.down({ button });
    let result: T;
    try {
      result = await body();
    } catch (failure) {
      try {
        await this.page.mouse.up({ button });
      } catch {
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

  /**
   * Travel to `target` and make sure a press there would reach it (#19).
   *
   * Asks the page what is at the point — the target or anything inside it is
   * a hit — and, while something else is, waits for it to clear, polling
   * every `COVERED_POLL_MS` up to `coveredWaitMs`. Then refuses with
   * `TargetCoveredError`, naming what is there. Nothing is pressed on that
   * path; the pointer has travelled, as a person's would before noticing.
   *
   * Asked *after* the journey, immediately before the press, because that is
   * the moment the answer is about: a tooltip opened by the hover on the way
   * in covers the target as surely as a modal does. Each poll resolves the
   * target again, since whatever was covering it may also have moved it.
   *
   * Only presses check. `click`, `doubleClick`, `rightClick` and the start
   * of a drag press on the target, and a press that lands elsewhere is the
   * lie this exists to stop. `moveTo` and `wheel` press nothing. A drag's
   * *destination* is not checked: what is under the pointer at the end of a
   * drag is very often the drag's own preview, which follows the pointer and
   * is by design in front of the drop target, so a check there would refuse
   * drags that work.
   *
   * Only element targets with an `evaluate` (a `Locator`, an `ElementHandle`)
   * can be asked, and only when the point is inside the element's box — see
   * `missedBy`. A point or a function target is never checked: aiming where
   * no element is, is half of what this library is for.
   */
  private async reachToPress(target: Target): Promise<Point> {
    const nudge = jitter({ x: 0, y: 0 }, this.options.jitterPx, this.random);
    const budget = Math.max(0, this.options.coveredWaitMs);
    // Counted and timed both. The polls' own sum is what a fake page sees,
    // since its clock does not move; the clock is what a real page needs,
    // since every poll also spends two round trips the sum leaves out —
    // measured, 30 polls of 50 ms took 2.4 s in Chromium on the sum alone.
    const started = Date.now();
    let waited = 0;
    let first = true;
    for (;;) {
      const aim = await resolveAim(target);
      const point = { x: aim.point.x + nudge.x, y: aim.point.y + nudge.y };
      if (first || point.x !== this.cursor.x || point.y !== this.cursor.y) {
        await this.travel(point);
        first = false;
      }
      const miss = aim.element && aim.box ? await missedBy(aim.element, aim.box, point) : null;
      if (!miss) return point;
      const elapsed = Math.max(waited, Date.now() - started);
      if (elapsed >= budget) {
        throw new TargetCoveredError(describeTarget(target, "target"), miss, point, budget);
      }
      const pause = Math.min(COVERED_POLL_MS, budget - elapsed);
      await this.page.waitForTimeout(pause);
      waited += pause;
    }
  }

  /** Pause, the way a person pauses between actions. */
  async settle(ms?: number): Promise<void> {
    await this.page.waitForTimeout(ms ?? this.options.settleMs);
  }

  private async travel(to: Point, via: Point[] = []): Promise<void> {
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
 * The characters a US keyboard types with Shift held, besides the capitals
 * (#40). The probe types as a US keyboard, because Playwright's key table is
 * a US one: it already sends `!` with the code `Digit1`, so holding Shift is
 * what makes that keystroke whole. Other layouts shift other characters
 * (AZERTY shifts the digits and not `!`), and are out of scope until a page
 * under test needs one.
 */
const US_SHIFTED_SYMBOLS = '~!@#$%^&*()_+{}|:"<>?';

/** One shifted character, or a run of characters that are not. */
const US_SHIFTED_RUNS = /[A-Z~!@#$%^&*()_+{}|:"<>?]|[^A-Z~!@#$%^&*()_+{}|:"<>?]+/g;

/** Whether a US keyboard types `key` with Shift held. */
function isUsShifted(key: string): boolean {
  return /^[A-Z]$/.test(key) || (key.length === 1 && US_SHIFTED_SYMBOLS.includes(key));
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
 * and `Shift` is not among the chord's other segments.
 *
 * A lone capital is the other half (#28): `"Z"` on its own means the
 * capital a person types with Shift held, so it is sent as `"Shift+Z"`, and
 * arrives as a `Shift` keydown, `Z` with `shiftKey: true`, and the `Shift`
 * keyup. Playwright would otherwise send `Z` with Shift up.
 *
 * A US-shifted symbol (#40) is sent with Shift held, alone or in a chord:
 * `"!"` as `"Shift+!"`, and `"Control+!"` as `"Control+Shift+!"`, which is
 * what Ctrl+! is on a US keyboard. There is no unshifted reading of `!`, so
 * unlike a letter it is never lower-cased into something else.
 *
 * Everything else — a lower-case letter, a digit, a named key (`"Enter"`,
 * `"F5"`), an unshifted symbol (`"="`, `"/"`) — is forwarded untouched. The split mirrors
 * Playwright's own: a `+` that starts a segment is the key, not a separator,
 * so `"Control++"` is Control and `+`.
 */
function asKeyboardSends(chord: string): string {
  const segments: string[] = [];
  let building = "";
  for (const char of chord) {
    if (char === "+" && building) {
      segments.push(building);
      building = "";
    } else {
      building += char;
    }
  }
  segments.push(building);

  const key = segments.at(-1) ?? "";
  const held = segments.slice(0, -1);
  if (!isUsShifted(key) || held.includes("Shift")) return chord;
  if (!/^[A-Z]$/.test(key)) return `${chord.slice(0, -key.length)}Shift+${key}`;
  if (held.length === 0) return `Shift+${key}`;
  return chord.slice(0, -1) + key.toLowerCase();
}
