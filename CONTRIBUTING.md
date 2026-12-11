# Contributing

This library drives a UI the way a person does. Everything below exists to keep that claim
true.

## Gates, before pushing

```sh
pnpm install --frozen-lockfile
./scripts/gates.sh                      # typecheck, unit tests, dist/ check, release names, API reference, repository checks
pnpm exec playwright install chromium   # once, for the browser suite
pnpm test:browser                       # the browser suite, real Chromium
```

CI runs the same `scripts/gates.sh`, and the browser suite as its own job. The header of
`scripts/gates.sh` says what it leaves to other jobs and why.

`dist/` is committed, because this package is consumed straight from git rather than from a
registry. `check-dist` is what stops a published tag from carrying a stale build: run `pnpm
build` and commit the result in the same change as the source.

## Development cycle

A large instruction becomes a **milestone**, named for the outcome rather than the task. One
**issue per deliverable or decision**, each stating the problem rather than the patch; the
instruction as a whole is an issue in that milestone too, and the rest reference it with
`Part of #N`. A **branch and a pull request per issue**, the description ending `Closes #N`,
assigned to the milestone — nothing lands on the default branch directly, and **the merge
closes the issue**, because closing it by hand loses the link between the issue and the commit
that answered it. Anything **found but not done becomes its own issue**, not a sentence in a
pull request body.

Finish this repository's open pull request before starting new work in it, so review has one
thing to hold at a time.

## Copyright and the contributor licence

The copyright in this project is held by GLODI-Engineering, which is what allows the project to be
licensed as a whole.

If you are contributing from outside GLODI-Engineering, you must agree to the
[Contributor License Agreement](CLA.md) before your pull request can be merged. It is a **licence
grant, not an assignment** — you keep the copyright in what you write, and you grant
GLODI-Engineering permission to license it, including under terms other than the one this
repository currently carries.

Agreeing takes one comment on your pull request; `CLA.md` says what to write. One agreement covers
your later contributions too.

## What belongs here

`Probe` stays generic: it knows about pointers, keys and targets, and nothing about any
application. Application vocabulary — `placeBlock`, `wirePorts`, a scenario — belongs in the
repository that has the application. See **Layering** in the README.

A new action earns its place by being something a person does that Playwright's own API does
not reproduce faithfully. An action that is a one-line call to `page.mouse` does not need to be
here.

## Testing discipline

Two suites, and a change usually belongs in one of them rather than both.

The unit suite runs against `tests/fake-page.ts`, which records the call stream instead of
rendering it. That is the right harness for the library's own arithmetic — interpolation,
easing, step counts, anchor maths, modifier bookkeeping — and it is deliberately *not* proof
that a real DOM accepts the event sequence as a drag.

That proof is `tests/browser/`, which drives a real Chromium against `tests/browser/fixture.html`
— a button, a canvas and a text input that log every event they receive — and asserts on what
arrived: the held button on every move of a drag, `dblclick` coalescing, `ctrlKey` on a chord,
a real `wheel` event, a computed coordinate landing on the element a browser laid out.

So: a new action, or any change to the event sequence a browser sees, needs a browser test.
Arithmetic and option plumbing do not. Browser specs are named `*.browser.ts`, because vitest
collects `*.spec.ts` and the two runners must not overlap. Keep the fixture a bare button,
canvas and input: the moment it looks like an application, the suite tests the resemblance.

## Releasing

See **Releasing** in the README: bump `package.json`, rebuild `dist/`, tag `vX.Y.Z`. Consumers
pin the tag, so a tag that was never built from its own source is the one failure mode that
matters.
