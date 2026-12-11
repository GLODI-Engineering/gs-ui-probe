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
{
    kind: "move";
    to: string;
    px?: number;
} | {
    kind: "click";
    to: string;
    button?: string;
} | {
    kind: "doubleClick";
    to: string;
} | {
    kind: "drag";
    from: string;
    to: string;
} | {
    kind: "wheel";
    to: string;
    px: number;
} | {
    kind: "press";
    key: string;
} | {
    kind: "type";
    text: string;
} | {
    kind: "note";
    text: string;
};
/** An action with when it started, how long it took and, if it threw, why. */
export interface RecordedAction {
    action: Action;
    at: number;
    durationMs: number;
    failed?: string;
}
/** One action as a line of the trace, such as `drag (120, 80) -> (320, 80)`. */
export declare function describeAction(action: Action): string;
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
export type TracedError<E extends Error = Error> = E & {
    readonly probeAction: ActionFailure;
};
/** Whether an error came out of an action, and so carries its trace. */
export declare function isTracedError(value: unknown): value is TracedError;
/** The actions a probe took, in order, with a readable `format()`; `probe.trace` is one. */
export declare class Trace {
    readonly actions: RecordedAction[];
    private readonly onAction;
    private readonly started;
    constructor(onAction?: (action: Action) => void);
    /**
     * Run `body`, recording it — and recording that it failed, if it does.
     *
     * A failure is re-thrown with the history attached, because the action that
     * threw is rarely the one that was wrong — and as the same error, so a
     * typed failure is still catchable by its type. See `traced`.
     */
    record<T>(action: Action, body: () => Promise<T>): Promise<T>;
    /** A free-text marker, for structuring a long scenario. */
    note(text: string): void;
    format(): string;
    clear(): void;
}
//# sourceMappingURL=trace.d.ts.map