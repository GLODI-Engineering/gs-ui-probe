# gs-ui-probe

Drive a web UI the way a person does: real pointer travel, real drags, real
keystrokes — against anything you can point at, including things that are not
elements.

Playwright underneath. It knows nothing about any application.

```ts
import { Probe } from "gs-ui-probe";

const probe = new Probe(page);

await probe.click(page.getByRole("button", { name: "Run" }));
await probe.drag(sourcePort, targetPort, { via: [{ x: 400, y: 200 }] });
await probe.press("Control+z");
```

## Install

Not on npm. The package is consumed straight from git — which is why `dist/` is committed —
so a tag is the version you pin:

```sh
pnpm add git+https://github.com/GLODI-Engineering/gs-ui-probe#v0.5.0
npm  install github:GLODI-Engineering/gs-ui-probe#v0.5.0
```

`@playwright/test` >= 1.40 is a **peer** dependency: `Probe` wraps a Playwright `Page` and
brings no browser of its own, so it uses the one your suite already installs
(`pnpm exec playwright install chromium`, once, if it does not yet). Nothing else is required
at runtime.

`Probe` drives the page and does not capture it: for a screenshot, call Playwright's own
`page.screenshot()` (or `locator.screenshot()`) after the actions that set the scene.

## Why it exists

An end-to-end test that fakes the interesting part tests nothing. The suite
this was extracted from had a file called `rc-circuit-manual-video.spec.ts`
which moved the mouse from one component's centre to another's and then
called `__gensim_wire_electrical(...)` to create the wire. It looked like a
mouse test. No wire was ever drawn by mouse, and every bug in the wiring
interaction was invisible to it.

Three things make the difference between that and a test that would have
caught them:

**The journey, not the endpoints.** `mouse.move(x, y)` dispatches one
`mousemove`. Plenty of UI never notices — a drag that only reads `mousedown`
and `mouseup` works fine. But a canvas drawing a live preview, a drop zone
that highlights on hover, a gesture that needs a movement threshold crossed:
each sees one event where a person produces fifty, and behaves differently
under test than in front of a user. `Probe` interpolates, with easing,
because a hand accelerates away from rest and slows into the target, and UI
that measures pointer velocity can tell.

**Aiming at things that are not elements.** On a canvas the positions that
matter are computed: the tip of a connector, a grid intersection, a spot
30 px right of a node. A library that only accepts locators pushes all of
that back onto the caller as hand-rolled `boundingBox()` arithmetic, which is
where the bugs live. So everything takes a `Target`: an element, an anchored
element, a point, or a function that works one out when the action runs —
the last one because a drag's destination often depends on what the drag
itself moved.

**Saying what it did.** A failure reports "expected 2 wires, got 1". The
useful question is which of the fourteen actions before it did not do what it
looked like it did. Every action is recorded, and a failure carries the
history with it.

## Targets

```ts
probe.click(locator)                                   // centre of an element
probe.click({ element: locator, anchor: "topLeft" })   // a corner of it
probe.click({ element: locator, anchor: "right", offset: { x: 12 } })
probe.click({ x: 420, y: 300 })                        // a point
probe.click(async () => portTipOf("R1", "p"))          // worked out on the spot
```

Anchors: `center` (default), `top`, `bottom`, `left`, `right`, `topLeft`,
`topRight`, `bottomLeft`, `bottomRight`.

Every anchor names a point inside the element, so a press there lands on it. A
browser hit-tests a box as half-open — its start is inside, `x + width` is the
first pixel of the neighbour — so the far-edge anchors (`right`, `bottom`,
`topRight`, `bottomLeft`, `bottomRight`) aim at the last pixel inside,
`x + width - 1` / `y + height - 1`, clamped to the box's start for a box under
two pixels across. The near-edge anchors (`top`, `left`, `topLeft`) are the
start itself. An offset is added afterwards, so
`{ anchor: "right", offset: { x: 12 } }` is 12 px past the last pixel —
beside the element, on purpose. (Before 0.5.0 the far edges were
`x + width` / `y + height`, and a press there reached the neighbour; #31.)
<!-- anchored: src/geometry.ts :: const right = Math.max(box.x, box.x + box.width - 1); -->
<!-- anchored: src/geometry.ts :: const bottom = Math.max(box.y, box.y + box.height - 1); -->

### Targets it refuses

An element target is checked before anything is dispatched, and two cases
throw rather than aim:

| the page reports | error | why |
| --- | --- | --- |
| no box at all — not attached, `display: none` | `TargetNotVisibleError` | there is no coordinate to aim at |
| a box with a zero side | `TargetHasNoAreaError` | there is a coordinate, and it is not on the element |

The second one is the sharper of the two, because a browser does report a box
for a zero-size element — `{x: 588, y: 37, width: 0, height: 0}`, not null.
Aiming at the centre of that box clicks whatever is painted underneath, so
the action succeeds, the trace says it succeeded, and the assertion that
fails is three steps later for no visible reason. Refusing is the only honest
answer.

**The rule is zero, not small.** Both sides of the box must be finite and
strictly positive. So `width: 0`, `height: 0`, zero in one dimension only,
and an element scaled away by `transform: scale(0)` are all refused — the
last needs no special case, since the box a browser reports for it is already
`0 x 0`. A **sub-pixel** box is not: `width: 0.4px` reports about `0.39` and a
click at the centre of it genuinely arrives on the element, so refusing it
would refuse an action that works. Zero is where the browser's own hit
testing changes its answer, which is why the line is drawn there rather than
at a threshold someone chose.

Two consequences worth knowing:

- An **offset does not excuse it**: `{ element, offset: { x: 20 } }` is
  refused too, so that the same target does not throw or not depending on a
  number added afterwards. To aim near a zero-size marker rather than on it,
  use a function target that reads its box and returns the point you mean.
- A **point or a function target is never checked**. Aiming where no element
  is, is half of what this library is for.

If a target of yours may legitimately have no area, ask instead of catching:
`isAimableBox(await locator.boundingBox())`.

### Targets it will not press on: covered or clipped

A box can be whole and still not be hit. Measured in Chromium, clicking the
centre of the box the browser reported:

| the target | its box | the press lands on |
| --- | --- | --- |
| `clip-path: inset(50%)` on a 40 x 40 div | `40 x 40` | the parent |
| a 40 x 40 div under a full-page overlay | `40 x 40` | the overlay |

So before every press — `click`, `doubleClick`, `rightClick` and the start of
a `drag` — the probe travels to the target and asks the page what is at that
point (`document.elementFromPoint`, in the target's own frame and shadow
root). The target, or anything inside it, is a hit: clicking a button's label
clicks the button. For a target inside a same-origin iframe, each enclosing
page is asked too, so a modal in the top page over the iframe is a cover even
though the iframe's own document cannot see it. A CSS transform on an iframe
or around it — a scale (#37), a rotation or a skew (#44), by `transform` or by
the `rotate` and `scale` properties — is accounted for: the point is carried
into and out of each frame through the frame's real transform, and the top
page is asked at the press point itself. A `perspective` is not modelled, and
across an origin boundary, where the page may not look at the frames around
it, the point is carried in proportion to the boxes, which is exact for
translations and scales only. An element with `pointer-events: none` is passed through by
`elementFromPoint` exactly as by the press, so a transparent overlay is not a
cover.

If something else is there, the probe **waits for it to clear** — polling every
50 ms, for up to `coveredWaitMs` (default **1500 ms**) — and then refuses with
`TargetCoveredError`, naming what the press would have reached:
<!-- anchored: src/probe.ts :: export const COVERED_POLL_MS = 50; -->

```text
click locator('#target-button') failed: Cannot press on locator('#target-button'): a press
at (86, 40) would reach div#veil, which covers it, and still would after waiting 1500 ms.
Wait for it to go, or dismiss it, before acting. To press whatever is at that point
regardless, aim at the point rather than the element.
```

The wait exists because a modal fading out, a menu closing or a loading veil
lifting between two actions is routine, and those transitions take 150–500 ms
in the usual design systems. 1500 ms covers them with room for a slow CI
runner, and is still short enough that a cover which is not going away is
reported while the step that met it is the obvious suspect. An uncovered
target pays one round trip and no wait. Nothing is pressed on a refusal; the
pointer has travelled there, as a person's would before noticing.

What the error carries: `covering` (the selector-like description, or `null`
when the point reaches no element because it is outside the viewport — this
library does not scroll), `contains` (the element reached *contains* the
target: it is clipped, `visibility: hidden` or `pointer-events: none` itself,
rather than covered), `point` and `waitedMs`.

Where the check does not run, and why:

- **`moveTo` and `wheel`** press nothing.
- **A drag's destination.** What is under the pointer at a drop is very often
  the drag's own preview, which follows the pointer in front of the drop
  target by design; checking there would refuse drags that work.
- **A point or a function target**, which has no element to compare with, and
  an **element target aimed outside its own box** by an offset. Every anchor
  on its own is inside the box, the far edges included, and is checked.
- **A hand-written `HasBoundingBox`** with no `evaluate(fn, arg)` to ask the
  page with. A Playwright `Locator` or `ElementHandle` has one.

There is no option that turns it off: a press reported as a success that
landed on another element is the one outcome ruled out. To press whatever is
at a position, aim at the position.

**`drag` is the one that resolves late.** A `click`, `moveTo` or `wheel`
whose box is refused is refused before anything is dispatched, so the page is
untouched. A drag's
destination and waypoints resolve *after* the press — deliberately, because
where a drag ends often depends on what the drag itself moved — so a refusal
there arrives with the button down. The button is released before the error
travels on (#18), and the page is left with a press and a release it did not
ask for. That is the cheap half of the trade: a button the browser still
believes is held turns the next `moveTo` into a drag and the next `click`
into a release-then-click, and the failure that gets reported is a later,
innocent action.

**Modifiers are released the same way.** `withModifiers` — which backs the
`modifiers` option of `click`, `doubleClick` and `drag` — releases every
modifier it pressed, each independently of the others, so one refused `keyup`
no longer leaves the rest held and every later action arriving shifted. And a
release that fails cannot replace the error you were about to catch: on a
failing action the typed refusal is what reaches you, while a release that
fails when the action itself succeeded is reported rather than hidden. If
several releases fail you are told about the first in release order — the
modifier pressed last — after all of them have been attempted (#24).

**Both arrive at the caller with their type.** An action attaches its trace to a failure (see
below) without replacing it, so the error you catch from `click` is the error the library
raised — which is the difference between a retry loop that is right and one that spins:

```ts
try {
  await probe.click(locator);
} catch (error) {
  if (error instanceof TargetHasNoAreaError) throw error;      // never retry: aim elsewhere
  if (error instanceof TargetCoveredError) throw error;        // it already waited: dismiss the cover
  if (error instanceof TargetNotVisibleError) await retry();    // not rendered yet, maybe
  throw error;
}
```

## Actions

Every public member of `Probe`, generated from `src/probe.ts` and its TSDoc (the text your
editor shows on hover); the options each one takes are under **Options** below.

<!-- generated:probe-members (scripts/gen-api-reference.mjs) -- do not edit by hand -->
| member | what it does |
| --- | --- |
| `trace` | Every action this probe has taken, in order; attached to the error of a failing one. |
| `with(options)` | A probe like this one, with some options changed; the original is untouched. |
| `position` | Where the pointer is, as far as this probe knows. |
| `pointOf(target)` | Resolve a target without moving. |
| `moveTo(target)` | Travel to `target` without pressing. |
| `click(target, options?)` | Travel to `target` and click it, once its hit test passes. |
| `doubleClick(target, options?)` | A real double-click, not two clicks: one `dblclick` with `detail: 2`, which a UI listening for `dblclick` hears and two independent clicks never produce. |
| `rightClick(target)` | `click` with the right button. |
| `drag(from, to, options?)` | Press at `from`, travel to `to`, release. |
| `dragBy(from, dx, dy, options?)` | Drag from a target by a pixel offset. |
| `marquee(from, to, options?)` | Rubber-band from one corner to another. |
| `wheel(target, deltaY, deltaX?)` | Travel to `target`, then scroll the wheel by `deltaY` (and `deltaX`, default 0) pixels. |
| `press(keys)` | `press("Control+z")`, or a sequence: `press(["Escape", "Enter"])`. |
| `type(text, options?)` | Type `text` one keystroke at a time, as a US keyboard types it. |
| `withModifiers(modifiers, body)` | Hold modifiers for the duration of `body`, releasing every one of them even if it throws. |
| `settle(ms?)` | Pause, the way a person pauses between actions. |
<!-- /generated:probe-members -->

`doubleClick` is two presses with the right `clickCount`, not two clicks. `drag` releases the
button even when the destination or a waypoint turns out to be unaimable, and `withModifiers`
releases every modifier even if its body throws, without replacing the body's error. `press`
and `type` send keys as a US keyboard sends them: see **The probe types as a US keyboard**.

## Options

```ts
new Probe(page, {
  stepPx: 24,      // distance between move events
  maxSteps: 120,   // cap per leg, so a cross-screen drag is not thousands
  settleMs: 60,    // pause after each action
  jitterPx: 0,     // how far off target the pointer may land
  curvePx: 0,      // sideways wander on a drag path
  seed: 1,         // makes jitter and curvature reproducible
  typeDelayMs: 20,
  coveredWaitMs: 1500, // how long a press waits for a cover over its target to clear
  onAction: (a) => console.log(a),
});
```

<!-- Each default above is the constructor's; these fail the gate when one changes:
anchored: src/motion.ts :: export const DEFAULT_STEP_PX = 24;
anchored: src/motion.ts :: export const DEFAULT_MAX_STEPS = 120;
anchored: src/probe.ts :: settleMs: options.settleMs ?? 60,
anchored: src/probe.ts :: jitterPx: options.jitterPx ?? 0,
anchored: src/probe.ts :: curvePx: options.curvePx ?? 0,
anchored: src/probe.ts :: seed: options.seed ?? 1,
anchored: src/probe.ts :: typeDelayMs: options.typeDelayMs ?? 20,
anchored: src/probe.ts :: export const DEFAULT_COVERED_WAIT_MS = 1500;
anchored: src/probe.ts :: await this.page.waitForTimeout(options.holdMs ?? 40);
anchored: src/probe.ts :: await this.page.waitForTimeout(options.dropDelayMs ?? 40);
-->

Every option, generated from the TSDoc of `ProbeOptions`, `ClickOptions` and `DragOptions`:

<!-- generated:options (scripts/gen-api-reference.mjs) -- do not edit by hand -->
| option | type | what it does |
| --- | --- | --- |
| `ProbeOptions.stepPx` | `number` | Roughly how far the pointer travels between move events. Default 24. |
| `ProbeOptions.maxSteps` | `number` | Hard cap on move events per leg. Default 120. |
| `ProbeOptions.settleMs` | `number` | Pause after each action, letting the app react. Default 60 ms. |
| `ProbeOptions.jitterPx` | `number` | How far off a target the pointer may land, in pixels. Default 0. |
| `ProbeOptions.curvePx` | `number` | Sideways wander on a drag path. Default 0. |
| `ProbeOptions.seed` | `number` | Makes jitter and curvature reproducible. Default 1. |
| `ProbeOptions.typeDelayMs` | `number` | Delay between keystrokes when typing. Default 20 ms. |
| `ProbeOptions.coveredWaitMs` | `number` | How long a press waits for whatever covers its target to clear before it is refused with `TargetCoveredError`. Default 1500 ms; see `DEFAULT_COVERED_WAIT_MS` for why. `0` asks once and refuses at once. |
| `ProbeOptions.onAction` | `(action: Action) => void` | Called with each action as it is recorded. |
| `ClickOptions.button` | `MouseButton` | The button pressed. Default `"left"`. |
| `ClickOptions.modifiers` | `Modifier[]` | Modifier keys held around the press, all released even if it fails. |
| `ClickOptions.clickCount` | `number` | The `detail` the press reports. Default 1; use `doubleClick` for a real double-click. |
| `DragOptions.button` | `MouseButton` | The button held for the drag. Default `"left"`. |
| `DragOptions.modifiers` | `Modifier[]` | Modifier keys held from before the press until after the release. |
| `DragOptions.via` | `Target[]` | Points the drag must pass through, in order. |
| `DragOptions.holdMs` | `number` | Pause after pressing, before moving. Default 40 ms. |
| `DragOptions.dropDelayMs` | `number` | Pause before releasing, so a drop target can register the hover. Default 40 ms. |
<!-- /generated:options -->

`probe.with({...})` returns a variant with some options changed, without disturbing the
original. The variant is a new probe: it starts its own empty `trace`, restarts the seeded
random stream from `seed`, and does not inherit `onAction`, so pass that again if the variant
should report too.
<!-- anchored: src/probe.ts :: return new Probe(this.page, { ...this.options, ...options }); -->
<!-- anchored: src/probe.ts :: private readonly options: Required<Omit<ProbeOptions, "onAction">>; -->

**On jitter.** Raise it to find hit targets that are smaller than they look.
Keep it well below the real tolerance of what you are aiming at, or you are
testing the jitter rather than the UI. It is seeded, so a failure reproduces.

**On `holdMs`.** Some UI only begins a drag after the pointer has been held
still for a moment, or needs a frame to set up a preview. Pressing and moving
in the same tick skips that and the drag silently does nothing.

## Layering

`Probe` is the bottom layer and stays generic. Application vocabulary goes
above it:

```
scenario    "build the circuit"        — calls actions only
actions     placeBlock, wirePorts, …   — calls the probe only
gs-ui-probe click, drag, press         — knows nothing about your app
```

Keep the middle layer in your own repo. If an action needs a concept from
your domain, it belongs there, not here.

## What it did: `probe.trace`

Every action is recorded on `probe.trace` as it happens, and a failing action throws with the
whole history attached — because the action that throws is rarely the one that was wrong.

The history is attached to the error that was raised rather than to a new one, so the class
survives the trip out (#17): `instanceof TargetHasNoAreaError` works on what `click` threw, the
message gains the action and the history, and `error.probeAction` carries the same context as
fields — `action`, `trace` (the history frozen at the failure, since the probe may keep going
afterwards) and `originalMessage` (what the error said before any of this was added). A thrown
value that is not an `Error` has no class to keep, so that one is wrapped, with `cause` pointing
at it. `isTracedError(error)` is the type guard.

That includes `moveTo` and `dragBy`, which work out a distance or a destination from their
target and used to resolve it before recording, so a refusal there left no line and no
`probeAction` (#22). They now record first, like every other action. A refused move reads
`move to the palette <-- FAILED` with no distance, since the target never became a
coordinate; one that succeeds reads `move to the palette (120px)`. A refused `dragBy` reads
`drag X -> by (60, -20) <-- FAILED`, and one that resolved reads `drag X -> (200, 100)`.
`onAction` hears of a move as it starts, before its distance is known.

```ts
import { describeAction, Probe } from "gs-ui-probe";

const probe = new Probe(page, { onAction: (a) => console.log(describeAction(a)) });

probe.trace.note("build the divider");
await probe.click(addResistor);
await probe.drag(sourcePort, targetPort);
await probe.press("Control+s");

console.log(probe.trace.format());
```

```text
what the probe did:
     0ms -- build the divider
     0ms    click (120, 80)
     1ms    drag (120, 80) -> (320, 80)
     1ms    press Control+s
```

| member | what it gives you |
| --- | --- |
| `trace.actions` | `RecordedAction[]` — each with `at`, `durationMs` and `failed` when it threw |
| `trace.format()` | the block above, as a string; this is what an action's error message carries |
| `trace.note(text)` | a free-text marker, printed with `--`, for structuring a long scenario |
| `trace.clear()` | forget everything so far, for a per-step assertion |
| `error.probeAction` | on a failure: the `action`, the `trace` as it was, and the `originalMessage` |
| `onAction` option | a callback per action, for streaming into your own reporter |

## Everything the package exports

Besides `Probe`, the package exports the pieces it is built from, so a caller can aim and
measure without going through an action. The table is generated from `src/index.ts` and the
TSDoc on each symbol; `node scripts/gen-api-reference.mjs` rewrites it, and the gate fails
when it is behind.

<!-- generated:exports (scripts/gen-api-reference.mjs) -- do not edit by hand -->
| export | kind | what it is |
| --- | --- | --- |
| `Probe` | class | Drives a page the way a person does: travels to each target, then presses, drags or types. |
| `Trace` | class | The actions a probe took, in order, with a readable `format()`; `probe.trace` is one. |
| `TargetCoveredError` | error class | A press would land on something other than the target, and still did once the wait for it to clear ran out. |
| `TargetHasNoAreaError` | error class | A target whose box exists but encloses no pixel, so aiming at it would hit something else. |
| `TargetNotVisibleError` | error class | A target the page has no box for at all, so there is nothing to aim at. |
| `anchorPoint` | function | The point an anchor names within a box. |
| `describeAction` | function | One action as a line of the trace, such as `drag (120, 80) -> (320, 80)`. |
| `describeTarget` | function | Describe a target for a trace line, without touching the page. |
| `distance` | function | The straight-line distance between two points, in pixels. |
| `easeInOutCubic` | function | Ease-in-out. A real hand accelerates away from rest and slows into the target; linear interpolation does neither, and UI that measures pointer velocity (inertial panning, flick gestures) can tell. |
| `isAimableBox` | function | Whether a box is one this library will aim at — the rule documented on `TargetHasNoAreaError`. |
| `isPoint` | function | Whether a target is a plain point (numeric `x` and `y`, no `boundingBox`). |
| `isTracedError` | function | Whether an error came out of an action, and so carries its trace. |
| `jitter` | function | `point` nudged by up to `radius` px, deterministically. |
| `makeRandom` | function | Deterministic, seeded, and good enough for jitter. Mulberry32. |
| `pathBetween` | function | The points a pointer visits going from `from` to `to`. |
| `resolveTarget` | function | Resolve a target to a viewport coordinate. |
| `DEFAULT_COVERED_WAIT_MS` | constant | How long a press waits for a cover over its target to clear, by default. |
| `DEFAULT_MAX_STEPS` | constant | The default cap on move events per leg: `ProbeOptions.maxSteps`. |
| `DEFAULT_STEP_PX` | constant | The default distance between move events, in pixels: `ProbeOptions.stepPx`. |
| `ActionFailure` | interface | The context an action's failure carries, besides whatever the error said. |
| `AnchoredTarget` | interface | An element, a point of its box to aim at, and an offset added after. |
| `BoxLike` | interface | An element's box in page pixels, as Playwright's `boundingBox()` reports it. |
| `ClickOptions` | interface | How `click` presses. `doubleClick` reads only `modifiers`. |
| `DragOptions` | interface | How `drag`, `dragBy` and `marquee` press, hold and release. |
| `HasBoundingBox` | interface | Anything with a `boundingBox()` — a Playwright Locator satisfies this. |
| `HitMiss` | interface | What a hit test reports when a press would not reach the target. |
| `HitTestable` | interface | A target that can run a function in the page against its own element. |
| `PageLike` | interface | The slice of Playwright's `Page` this library actually uses. |
| `PathOptions` | interface | How `pathBetween` spaces, caps and bends the points of a path. |
| `Point` | interface | A position in page pixels. |
| `ProbeOptions` | interface | How a `Probe` moves, pauses and types; every field is optional. |
| `RecordedAction` | interface | An action with when it started, how long it took and, if it threw, why. |
| `Action` | type | One recorded action, as `onAction` receives it and `trace.actions` holds it. |
| `Anchor` | type | Which part of an element's box to aim at. |
| `Modifier` | type | A modifier key held around a press: see `Probe.withModifiers`. |
| `MouseButton` | type | A mouse button, as Playwright names it. |
| `Target` | type | Anything you can aim at: an element, an anchored element, a fixed point, or a function that works one out when the action runs. |
| `TracedError` | type | An error that has come out of `Trace.record`, carrying its context. |
<!-- /generated:exports -->

## Testing it

Two suites, for two different questions.

```sh
./scripts/gates.sh   # typecheck, the unit tests against a recording fake, and the repository checks
pnpm test:browser    # the tests driving a real Chromium
```

`PageLike` is the handful of methods this library actually uses, so a fake
that records events substitutes for a browser. That fake answers *did the
probe emit the right calls* — interpolation, easing, step counts, anchor
arithmetic, modifier bookkeeping, the trace — and it answers it in under a
second.

It cannot answer *what a browser makes of those calls*, and that is the half
of this library that faces the world. So `tests/browser/` drives a real
Chromium against `tests/browser/fixture.html` — a page with a button, a
canvas and a text input that logs every event it receives — and asserts on
what the page got: that the moves between a press and a release carry the
held button, so a listener sees a drag and the canvas actually draws; that
`doubleClick` coalesces into one `dblclick` with `detail: 2` while two
separate clicks do not; that `press("Control+Z")` arrives as a `keydown` of
`"z"` with `ctrlKey` set and `shiftKey` clear, while a capital or a US-shifted
symbol arrives with Shift held around it and lands in the field; that a `wheel` delta arrives as
a `wheel` event rather than being swallowed; that a zero-size target is refused, and that the click it
refuses really would have landed on the parent; that a clipped-away target and one under an overlay
are refused naming what is there, that a cover which clears within the wait is waited out, and that
a hit on a descendant or through a `pointer-events: none` cover is not refused; that a drag which fails after
its press leaves no button held, so the journey after it reports `buttons: 0`
and the canvas it crosses draws nothing.

The first run needs the browser:

```sh
pnpm exec playwright install chromium
```

### The probe types as a US keyboard

Playwright's key table is a US one: it sends `!` with the code `Digit1` and
`?` with `Slash`, whatever the machine's layout. `press` and `type` complete
that picture, so every keystroke is one a US keyboard produces:

- **A capital is typed with Shift held** (#28). Playwright, given `"Z"`, sends
  the letter with Shift up. `press("Z")` is sent as `"Shift+Z"`: a `Shift`
  keydown, `Z` with `shiftKey: true`, then the `Shift` keyup. `type()` does
  the same for every `A`–`Z` in its text.
- **So is every symbol a US keyboard shifts** (#40):
  `` ~ ! @ # $ % ^ & * ( ) _ + { } | : " < > ? ``.
  <!-- anchored: src/probe.ts :: const US_SHIFTED_SYMBOLS = '~!@#$%^&*()_+{}|:"<>?'; --> `press("!")` arrives as
  `Shift`, `!` (`code: "Digit1"`, `shiftKey: true`), `Shift` up, and the field
  receives `!`; `type()` does the same for each of them. In a chord too:
  `press("Control+!")` is sent as `"Control+Shift+!"`, which is Ctrl+! on a
  US keyboard.
- **A chord's letter is lower-cased unless `Shift` is in the chord** (#15).
  Playwright, given `"Control+Z"`, presses the *character* `Z` with Shift up,
  so a handler written as `event.key === "z" && event.ctrlKey` never fired
  for it. `press("Control+Z")` and `press("Control+z")` both arrive as
  `key: "z"`, `code: "KeyZ"`; `press("Control+Shift+Z")` arrives as `"Z"` with
  `shiftKey` true, as Ctrl+Shift+Z does.

Everything else — lower-case letters, digits, unshifted symbols such as `=` or
`/`, named keys (`"Enter"`, `"F5"`) and chords that already say `Shift` — is
forwarded untouched. `type()` sends the runs between shifted characters to
Playwright's `type` as they are. The trace shows each key as sent.

Other layouts are out of scope. On AZERTY `!` is unshifted and the digits are
shifted; on QWERTZ `@` needs AltGr. A page under test that reads `shiftKey`
sees US keystrokes, as it already saw US key codes. Characters outside the US
table (`é`, `€`) are not keys to Playwright at all: `press` rejects them and
`type` inserts them as text, with an `input` event and no keydown.

## Releasing

`dist/` is committed, because this package is consumed straight from git rather
than a registry. A `prepare` script would make every consumer — and every CI
runner — clone the repository and run a full install with a TypeScript
toolchain just to get the build; shipping the output avoids all of it.

So a release is three steps, and the second is easy to forget:

```bash
# 1. set package.json "version" to X.Y.Z and README's install lines to #vX.Y.Z
#    (the gate's release-names check fails until they agree)
pnpm build          # 2. refresh dist/ — the consumer sees this, not src/
./scripts/gates.sh && pnpm test:browser
git commit -am "..." && git tag vX.Y.Z && git push --follow-tags   # 3. tag it
```

Then bump the tag in whatever depends on it.
