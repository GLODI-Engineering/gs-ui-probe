export { DEFAULT_COVERED_WAIT_MS, Probe } from "./probe.js";
export { TargetCoveredError } from "./hit.js";
export type { HitMiss, HitTestable } from "./hit.js";
export type {
  ClickOptions,
  DragOptions,
  Modifier,
  MouseButton,
  PageLike,
  ProbeOptions,
} from "./probe.js";
export {
  anchorPoint,
  describeTarget,
  distance,
  isAimableBox,
  isPoint,
  resolveTarget,
  TargetHasNoAreaError,
  TargetNotVisibleError,
} from "./geometry.js";
export type {
  Anchor,
  AnchoredTarget,
  BoxLike,
  HasBoundingBox,
  Point,
  Target,
} from "./geometry.js";
export {
  DEFAULT_MAX_STEPS,
  DEFAULT_STEP_PX,
  easeInOutCubic,
  jitter,
  makeRandom,
  pathBetween,
} from "./motion.js";
export type { PathOptions } from "./motion.js";
export { describeAction, isTracedError, Trace } from "./trace.js";
export type { Action, ActionFailure, RecordedAction, TracedError } from "./trace.js";
