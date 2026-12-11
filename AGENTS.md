# Agent guidelines

`gs-ui-probe` drives a web UI the way a person does: interpolated pointer
travel, real drags, real keystrokes, aimed at anything you can point at —
including positions that are not elements. Playwright underneath. It knows
nothing about any application. [`README.md`](README.md) carries the rationale
and the full API; read it first, it is written for someone using the library
and this file is written for someone changing it.

## Authority order

1. Mechanical gates: `scripts/gates.sh`, and the browser suite (`pnpm test:browser`).
2. This file.
3. **[`.agents/skills/`](.agents/skills/README.md)**: documentation, and every deletion or rename, follows [`write-documentation`](.agents/skills/write-documentation/SKILL.md); every gate, check and copied file follows [`write-a-gate`](.agents/skills/write-a-gate/SKILL.md). Both are copies of gsim-core's, checked by `check-skill-copies.sh`. Change them there first.
4. `README.md`.

## Project boundaries — the one rule that matters

**No application vocabulary enters this repository.** `Probe` is the bottom
layer of three:

```
scenario    "build the circuit"        — calls actions only
actions     placeBlock, wirePorts, …   — calls the probe only
gs-ui-probe click, drag, press         — knows nothing about your app
```

The middle layer lives in the consuming repository. A method named for a
domain concept — `wirePorts`, `placeComponent`, `selectNode` — belongs there,
however convenient it would be here. The moment this library knows what a port
is, it stops being usable by the next application and starts needing a release
every time that one application changes.

Two consequences worth stating, because both are tempting:

- A new action is justified by a *pointer or keyboard* behaviour that callers
  cannot express by composing the existing ones, never by a caller's use case.
  `marquee` qualifies: a rubber-band selection is a press, a path and a
  release that no sequence of `click` and `moveTo` produces. A `placeBlock`
  does not qualify, whatever it would save its caller.
- `PageLike` stays the smallest interface this library actually calls. It
  exists so a recording fake substitutes for a browser in the tests; every
  method added to it is a method that fake must grow, and a reason the next
  consumer's page object might not fit. The hit test of #19 added nothing to
  it: the question is about one element, so it is asked through the target's
  own `evaluate` (a `Locator` has one), and the fake's `fakeElement` grew
  that instead.

Playwright is a **peer** dependency on purpose: the consumer owns the browser,
the version and the test runner. Do not promote it to a direct dependency.

## Required gates

Run both before pushing, never after:

```bash
pnpm install --frozen-lockfile
./scripts/gates.sh   # typecheck, unit tests, dist/ check, release names, repository checks
pnpm test:browser    # the browser suite, a real Chromium against a fixture page
```

CI's `node` job runs that same `scripts/gates.sh` on every push to `main` and
every pull request, and `scripts/check-documented-gate-is-ci.sh` fails if a
document or CI spells the gate any other way (gsim-core#170, rule 6). The
browser suite is its own job, after the gate: it costs a ~200 MB Chromium
download and there is no sense paying for it to confirm a typecheck that
already failed. A Conventional Commits check runs on the pull request's
subjects.

`pnpm test:browser` needs the browser revision that the installed
`@playwright/test` pins, which is a one-off:

```bash
pnpm exec playwright install chromium
```

If that is skipped the runner says `Executable doesn't exist at
~/.cache/ms-playwright/chromium_headless_shell-<rev>/…`. It means a revision
is missing from the cache, nothing more — not that the browser cannot run
here. A cache holding *neighbouring* revisions produces the same message, so
read the revision number in it before concluding anything.

`"types": []` in `tsconfig.json` is deliberate and should stay. Nothing here
touches a Node API, and an empty list stops `tsc` pulling in whatever
`@types/*` it finds walking up from the checkout. With `["node"]` the typecheck
passed for a year on a workstation that happened to have `@types/node` in
`$HOME` and failed on every clean machine; CI found it on its first run (#7).

## `dist/` is committed, and that is not an accident

Consumers install this package straight from git rather than from a registry,
so the committed build output is what they load. A `prepare` script would
force every consumer — and every CI runner that depends on them — to clone
this repository and run a full TypeScript install just to obtain the build.

The price is that `src/` and `dist/` can disagree. A commit that edits `src/`
and forgets `pnpm build` passes the typecheck and all the tests, because both
read `src/`, and ships the previous behaviour to every consumer. `pnpm
check-dist` is what keeps that honest, in CI and before a push. So a release
is:

```bash
# set package.json "version" to X.Y.Z and README's install lines to #vX.Y.Z
# (pnpm check-release fails until they agree)
pnpm build                       # refresh dist/ — consumers see this, not src/
./scripts/gates.sh               # includes check-release
git commit -am "..." && git tag vX.Y.Z && git push --follow-tags
```

Then bump the tag in whatever depends on it.

## Testing discipline

Two suites, and knowing which one a change belongs in is most of the
discipline.

**`tests/*.test.ts` — the fake, 101 tests, no browser.** They run against
`tests/fake-page.ts`, a recorder implementing the `PageLike` methods, and
assert on the call stream it captures: how many moves a leg produced, where
they landed, the easing, the anchor arithmetic, which modifiers were held and
released, what the trace recorded. That is the right shape for this library's
own arithmetic and it runs in under a second. Keep it browser-free — the
speed is the point, and a fake that has to be a browser is just a worse
browser.

**`tests/browser/*.browser.ts` — a real Chromium, 138 tests.** They load
`tests/browser/fixture.html` over `file://` — a button, a canvas, a text
input, one button in an open shadow root and one in an iframe, and a script logging every event the page receives into
`window.__probeEvents` — and assert on what arrived. The fake can say the
probe called `mouse.down()` and then forty `mouse.move()`s; only a browser
says whether that is a drag. So this half owns the questions the fake cannot
reach: that the moves between press and release carry the held button in
`buttons`, that the canvas therefore draws; that `doubleClick` coalesces into
one `dblclick` with `detail: 2` while two spaced clicks do not; that
`press("Control+Z")` lands as a `keydown` of `"z"` with `ctrlKey` set and
`shiftKey` clear, as a keyboard sends it (#15), while `press("Z")` and a
capital in `type()` arrive with Shift held around the letter (#28), and so do
the symbols a US keyboard shifts, alone, typed or in a chord (#40); that a `wheel`
delta arrives as a `wheel` event; that an anchored target's computed
coordinate hits the element a browser laid out, not its neighbour — every
anchor, the far edges included, on a button, the canvas, the input and boxes
of one pixel and under (#31); that a
zero-size element is refused rather than clicked through, which only a
browser can establish, because only a browser reports a box for one (#16); and that a target with a whole box
which a press would still miss — clipped away, or under a cover — is refused
naming what is there, while a hit on its descendant or through a
`pointer-events: none` cover is not (#19); and that the hit test is asked in
the target's own tree, so a button inside a shadow root or an iframe is
pressed when it is clear and refused, naming the cover, when it is not (#32),
and still pressed when the hit lands in a shadow root nested in the target,
on a slotted child, or inside a closed root (#36), and inside an iframe
scaled by a transform, directly or one frame deeper (#37), or rotated or
skewed, pressed off-centre beside a cover or under one (#44).
The fake's elements answer the
hit test from a script, so they can only check *when* it is asked; whether
the answer agrees with where Chromium delivers the press is the browser's.

The filename suffix is load-bearing. vitest collects `**/*.{test,spec}.ts` by
default, so the browser specs are `*.browser.ts` and `playwright.config.ts`
matches on that. Name a browser spec `*.spec.ts` and `pnpm test` will try to
run it.

Which suite a change needs:

- Arithmetic, option plumbing, trace content → the fake. It is faster and the
  assertion is more precise.
- Anything that changes **what a browser sees** — the emitted event sequence,
  button or modifier state, click counts, where a coordinate lands → the
  browser suite, as well. That sequence is this library's actual contract,
  and a green fake suite says nothing about it.

**An assertion about a public error path goes through an action.** The browser
suite could only tell `TargetNotVisibleError` from `TargetHasNoAreaError` by
calling `resolveTarget` itself, because an action flattened both into a plain
`Error` — and reaching past `probe.click` is exactly why nobody noticed that
no caller could tell them apart either (#17). Asserting on a library internal
to check something a caller is promised does not test the promise; it hides
that the promise is broken. Testing `resolveTarget` on its own is still fine
— it is exported — but not *instead*.

**Jitter and curvature are seeded.** `seed` exists so a failure reproduces. A
test that depends on randomness without fixing the seed is a test that will
fail for someone else, once, unreproducibly.

**Browser assertions are about the browser, not the application.** The
fixture is a bare button, canvas and input on purpose. The moment it grows
something that resembles a real application's UI, the suite starts testing
that resemblance, and the project boundary above is gone.

## Development cycle

The gates above say how code is written. This says how the work is recorded,
which matters for the same reason: someone reads it later, and what they can
reconstruct is what was written down.

1. **A large instruction becomes a milestone**, named for the outcome rather
   than the task ("Docs and CI", not "add a workflow").
2. **One issue per deliverable phase or decision**, each stating the problem
   rather than the patch. The instruction as a whole — its reasoning, what it
   leaves open — is an issue in that milestone too, and the rest reference it
   with `Part of #N`.
3. **A branch and a pull request per issue**, the description ending
   `Closes #N`, assigned to the milestone. Nothing lands on the default branch
   directly.
4. **The merge closes the issue.** Closing it by hand loses the link between
   the issue and the commit that answered it, which is the whole point of the
   exercise.
5. **Anything found but not done becomes its own issue**, not a sentence in a
   pull request body. A merged pull request's prose is invisible; an open issue
   is not. A deliberate omission with a reason is worth more than a
   half-finished corner of a change.
6. **Gates run before pushing**, never after. A red branch spends someone's CI
   and tells the reader the author did not look.

Finish this repository's open pull request before starting new work in it, so
review has one thing to hold at a time.

## Commit messages

Conventional Commits, enforced by CI on pull requests: `feat`, `fix`, `docs`,
`style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`. The subject says
what changed; the body says why it needed to, and what was verified rather
than assumed.

Commits use the GitHub no-reply address, never a personal one. Check
`git config user.email` before the first commit in a fresh clone.
