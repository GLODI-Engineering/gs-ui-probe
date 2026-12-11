/**
 * What the probe did, in order.
 *
 * An end-to-end failure says "expected 2 wires, got 1". The useful question
 * is which of the fourteen actions before it did not do what it looked
 * like it did, and a trace is the cheapest way to answer it — far cheaper
 * than re-running with a video and watching.
 */

/** One recorded action, as `onAction` receives it and `trace.actions` holds it. */
export type Action =
  /** `px` is the distance travelled, absent when the target never resolved (#22). */
  | { kind: "move"; to: string; px?: number }
  | { kind: "click"; to: string; button?: string }
  | { kind: "doubleClick"; to: string }
  | { kind: "drag"; from: string; to: string }
  | { kind: "wheel"; to: string; px: number }
  | { kind: "press"; key: string }
  | { kind: "type"; text: string }
  | { kind: "note"; text: string };

/** An action with when it started, how long it took and, if it threw, why. */
export interface RecordedAction {
  action: Action;
  at: number;
  durationMs: number;
  failed?: string;
}

/** One action as a line of the trace, such as `drag (120, 80) -> (320, 80)`. */
export function describeAction(action: Action): string {
  switch (action.kind) {
    case "move":
      return action.px === undefined ? `move to ${action.to}` : `move to ${action.to} (${action.px}px)`;
    case "click":
      return `${action.button && action.button !== "left" ? `${action.button}-` : ""}click ${action.to}`;
    case "doubleClick":
      return `double-click ${action.to}`;
    case "drag":
      return `drag ${action.from} -> ${action.to}`;
    case "wheel":
      return `wheel ${action.px > 0 ? "down" : "up"} over ${action.to}`;
    case "press":
      return `press ${action.key}`;
    case "type":
      return `type ${JSON.stringify(action.text)}`;
    default:
      return action.text;
  }
}

/**
 * The context an action's failure carries, besides whatever the error said.
 *
 * Reachable as `probeAction` on the error itself, so a reporter can read the
 * action that failed instead of parsing it back out of a message.
 */
export interface ActionFailure {
  /** The action that was running when it threw. */
  readonly action: Action;
  /**
   * `trace.format()` as of the failure.
   *
   * Frozen here rather than read from the probe afterwards, because a probe
   * that keeps going — a retry, a cleanup, an `expect` that acts — keeps
   * appending to its trace, and by the time a caller looks the history is no
   * longer the one that failed.
   */
  readonly trace: string;
  /** The message the error had before the action and the history were added. */
  readonly originalMessage: string;
}

/** An error that has come out of `Trace.record`, carrying its context. */
export type TracedError<E extends Error = Error> = E & { readonly probeAction: ActionFailure };

/** Whether an error came out of an action, and so carries its trace. */
export function isTracedError(value: unknown): value is TracedError {
  return value instanceof Error && "probeAction" in value;
}

/**
 * What to write in a trace line's `failed`.
 *
 * An error from an action nested in this one has already had the prefix and
 * the whole history folded into its `message`, so reading `message` here
 * would put a copy of the trace inside the trace.
 */
function messageOf(thrown: unknown): string {
  if (isTracedError(thrown)) return thrown.probeAction.originalMessage;
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Add the action and the history to what an action threw, without replacing it.
 *
 * The obvious implementation of "re-throw with the trace attached" is `throw
 * new Error(...)`, and it was this one's for as long as there was a trace. It
 * costs the class: `resolveTarget` raises `TargetNotVisibleError` and
 * `TargetHasNoAreaError` precisely so that a caller can tell "not rendered"
 * (retry until it is) from "rendered with no area" (never retry, the target
 * is wrong), and a caller reaching those through `click` got a plain `Error`
 * and a message to pattern-match on (#17).
 *
 * So the error that came out of `body` is the error that goes on, and the
 * context is added to it. The two things that cost:
 *
 * - **It writes to an error this function did not construct.** Deliberate, and
 *   the alternatives are worse: a `cause`-only wrapper makes every caller
 *   look one level down and nests on nested actions, and copying the error
 *   onto a fresh object with the same prototype silently breaks any error
 *   class that keeps state in a private field. The original message is kept
 *   verbatim on `probeAction.originalMessage`, so nothing is destroyed; the
 *   error is also in flight and about to be thrown, not one someone is
 *   holding.
 * - **The trace text stays in `message`.** The whole value of a trace is that
 *   it appears in the failure a test runner prints, unasked. On a field alone
 *   it would be read by nobody, so it is in both places.
 */
function traced(thrown: unknown, action: Action, trace: string): unknown {
  // Already annotated by a `record` further in — an action nested inside
  // another, which is how a caller's own layer wraps these. The inner action
  // is the specific one and its history is this same history, so annotating
  // again would only stack prefixes and repeat the trace.
  if (isTracedError(thrown)) return thrown;

  const originalMessage = messageOf(thrown);
  const message = `${describeAction(action)} failed: ${originalMessage}\n\n${trace}`;
  const failure: ActionFailure = Object.freeze({ action, trace, originalMessage });
  // Non-enumerable, like `message` and `stack`: a runner that serialises an
  // error's own properties should not print the trace a second time.
  const carry = { value: failure, configurable: true };

  if (thrown instanceof Error) {
    try {
      Object.defineProperty(thrown, "message", {
        value: message,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(thrown, "probeAction", carry);
      return thrown;
    } catch {
      // Frozen or sealed. Nothing can be added to it, so fall through: the
      // wrapper below at least keeps it reachable, and its type with it.
    }
  }

  // Not an `Error` at all — a thrown string, a rejected value — or one that
  // refused the properties. There is no type to preserve, or no way to
  // preserve it, so this is the old behaviour plus a `cause`.
  const wrapper = new Error(message, { cause: thrown });
  Object.defineProperty(wrapper, "probeAction", carry);
  return wrapper;
}

/** The actions a probe took, in order, with a readable `format()`; `probe.trace` is one. */
export class Trace {
  readonly actions: RecordedAction[] = [];
  private readonly onAction: ((action: Action) => void) | undefined;
  private readonly started = Date.now();

  constructor(onAction?: (action: Action) => void) {
    this.onAction = onAction;
  }

  /**
   * Run `body`, recording it — and recording that it failed, if it does.
   *
   * A failure is re-thrown with the history attached, because the action that
   * threw is rarely the one that was wrong — and as the same error, so a
   * typed failure is still catchable by its type. See `traced`.
   */
  async record<T>(action: Action, body: () => Promise<T>): Promise<T> {
    const at = Date.now() - this.started;
    const begun = Date.now();
    this.onAction?.(action);
    try {
      const result = await body();
      this.actions.push({ action, at, durationMs: Date.now() - begun });
      return result;
    } catch (error) {
      const message = messageOf(error);
      this.actions.push({ action, at, durationMs: Date.now() - begun, failed: message });
      throw traced(error, action, this.format());
    }
  }

  /** A free-text marker, for structuring a long scenario. */
  note(text: string): void {
    this.actions.push({ action: { kind: "note", text }, at: Date.now() - this.started, durationMs: 0 });
    this.onAction?.({ kind: "note", text });
  }

  format(): string {
    if (this.actions.length === 0) return "(no actions recorded)";
    const lines = this.actions.map((entry) => {
      const time = `${String(entry.at).padStart(6)}ms`;
      const marker = entry.failed ? " <-- FAILED" : "";
      const prefix = entry.action.kind === "note" ? "--" : "  ";
      return `${time} ${prefix} ${describeAction(entry.action)}${marker}`;
    });
    return `what the probe did:\n${lines.join("\n")}`;
  }

  clear(): void {
    this.actions.length = 0;
  }
}
