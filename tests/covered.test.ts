/**
 * The bookkeeping of the hit test before a press (#19): when it is asked,
 * where, how long a press waits for a cover, and what a refusal carries.
 *
 * Whether the page's answer is *right* — that `elementFromPoint` agrees with
 * where Chromium delivers the press — is the browser suite's question, in
 * `tests/browser/covered.browser.ts`. The fake only says what it is told.
 */
import { describe, expect, it } from "vitest";

import { TargetCoveredError } from "../src/hit.js";
import { COVERED_POLL_MS, DEFAULT_COVERED_WAIT_MS, Probe } from "../src/probe.js";
import { isTracedError } from "../src/trace.js";
import { FakePage, fakeElement } from "./fake-page.js";

function probeOn(page: FakePage, options = {}) {
  return new Probe(page, { settleMs: 0, ...options });
}

const box = { x: 100, y: 100, width: 80, height: 40 };
const veil = { covering: "div#veil", contains: false };

/** The waits a press spent on a cover: the ones before the press. */
function waitsBeforePress(page: FakePage): number[] {
  const press = page.events.findIndex((event) => event.type === "down");
  const until = press === -1 ? page.events.length : press;
  return page.events
    .slice(0, until)
    .flatMap((event) => (event.type === "wait" ? [event.ms] : []));
}

describe("the hit test before a press", () => {
  it("asks once, at the point it is about to press, and then presses", async () => {
    const page = new FakePage();
    const target = fakeElement(box);
    await probeOn(page).click(target);

    // The offset into the box, so the page can re-read the box in its own
    // frame: the centre of an 80 x 40 box.
    expect(target.hitTests).toEqual([{ dx: 40, dy: 20 }]);
    expect(waitsBeforePress(page)).toEqual([]);
    expect(page.kinds().slice(-2)).toEqual(["down", "up"]);
  });

  it("asks about the jittered point, which is the one pressed", async () => {
    const page = new FakePage();
    const target = fakeElement(box);
    await probeOn(page, { jitterPx: 6, seed: 3 }).click(target);

    const pressedAt = page.moves().at(-1)!;
    expect(target.hitTests).toEqual([{ dx: pressedAt.x - box.x, dy: pressedAt.y - box.y }]);
  });

  it("waits out a cover that clears, polling, then presses", async () => {
    const page = new FakePage();
    const target = fakeElement(box, [veil, veil, veil, null]);
    await probeOn(page).click(target);

    expect(target.hitTests).toHaveLength(4);
    expect(waitsBeforePress(page)).toEqual([COVERED_POLL_MS, COVERED_POLL_MS, COVERED_POLL_MS]);
    expect(page.kinds().filter((kind) => kind === "down")).toHaveLength(1);
    // The pointer did not wander while it waited: the target had not moved,
    // so the journey is the one an uncovered click makes, and no more.
    const plain = new FakePage();
    await probeOn(plain).click(fakeElement(box));
    expect(page.moves()).toEqual(plain.moves());
  });

  it("refuses a cover that stays, after the default wait, and presses nothing", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    const error = await probe.click(fakeElement(box, [veil])).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TargetCoveredError);
    const covered = error as TargetCoveredError;
    expect(covered.covering).toBe("div#veil");
    expect(covered.contains).toBe(false);
    expect(covered.point).toEqual({ x: 140, y: 120 });
    expect(covered.waitedMs).toBe(DEFAULT_COVERED_WAIT_MS);
    expect(DEFAULT_COVERED_WAIT_MS).toBe(1500);
    expect(waitsBeforePress(page).reduce((a, b) => a + b, 0)).toBe(1500);
    expect(page.kinds()).not.toContain("down");
    expect(page.kinds()).not.toContain("up");

    // In the trace, as the action that failed, with the reason.
    expect(isTracedError(error) && error.probeAction.action.kind).toBe("click");
    expect(probe.trace.actions.at(-1)?.failed).toMatch(/div#veil, which covers it/);
    expect(covered.message).toMatch(/after waiting 1500 ms/);
  });

  it("waits as long as it is told, and 0 asks once", async () => {
    const slow = new FakePage();
    await expect(
      probeOn(slow, { coveredWaitMs: 120 }).click(fakeElement(box, [veil])),
    ).rejects.toBeInstanceOf(TargetCoveredError);
    // Never past the budget: the last poll is cut short.
    expect(waitsBeforePress(slow)).toEqual([50, 50, 20]);

    const page = new FakePage();
    const target = fakeElement(box, [veil]);
    const error = await probeOn(page, { coveredWaitMs: 0 })
      .click(target)
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(TargetCoveredError);
    expect(target.hitTests).toHaveLength(1);
    expect(waitsBeforePress(page)).toEqual([]);
    expect((error as Error).message).not.toMatch(/waiting/);
  });

  it("says a containing element is clipping, not covering", async () => {
    const page = new FakePage();
    const error = await probeOn(page, { coveredWaitMs: 0 })
      .click(fakeElement(box, [{ covering: "div#column", contains: true }]))
      .catch((thrown: unknown) => thrown);
    expect((error as Error).message).toMatch(/div#column, which contains it/);
    expect((error as Error).message).toMatch(/clip-path/);
  });

  it("says a point that reaches no element is outside the viewport", async () => {
    const page = new FakePage();
    const error = await probeOn(page, { coveredWaitMs: 0 })
      .click(fakeElement(box, [{ covering: null, contains: false }]))
      .catch((thrown: unknown) => thrown);
    expect((error as TargetCoveredError).covering).toBeNull();
    expect((error as Error).message).toMatch(/outside the viewport/);
  });

  it("applies to doubleClick, rightClick and the start of a drag", async () => {
    for (const act of [
      (probe: Probe, target: ReturnType<typeof fakeElement>) => probe.doubleClick(target),
      (probe: Probe, target: ReturnType<typeof fakeElement>) => probe.rightClick(target),
      (probe: Probe, target: ReturnType<typeof fakeElement>) => probe.drag(target, { x: 0, y: 0 }),
    ]) {
      const page = new FakePage();
      await expect(
        act(probeOn(page, { coveredWaitMs: 0 }), fakeElement(box, [veil])),
      ).rejects.toBeInstanceOf(TargetCoveredError);
      expect(page.kinds()).not.toContain("down");
    }
  });

  it("does not apply to a drag's destination, moveTo or wheel", async () => {
    // A drag's own preview is usually what is under the pointer at the drop.
    const page = new FakePage();
    const destination = fakeElement(box, [veil]);
    await probeOn(page, { coveredWaitMs: 0 }).drag({ x: 10, y: 10 }, destination);
    expect(destination.hitTests).toEqual([]);

    const hovered = fakeElement(box, [veil]);
    await probeOn(page, { coveredWaitMs: 0 }).moveTo(hovered);
    await probeOn(page, { coveredWaitMs: 0 }).wheel(hovered, 100);
    expect(hovered.hitTests).toEqual([]);
  });

  it("does not ask about a point outside the box", async () => {
    const page = new FakePage();
    const target = fakeElement(box, [veil]);
    const probe = probeOn(page, { coveredWaitMs: 0 });

    // Beside it, by offset: a position the caller worked out.
    await probe.click({ element: target, anchor: "right", offset: { x: 10 } });
    await probe.click({ element: target, anchor: "bottom", offset: { y: 1 } });
    expect(target.hitTests).toEqual([]);
  });

  it("asks about every anchor, the far edges included (#31)", async () => {
    const probe = probeOn(new FakePage(), { coveredWaitMs: 0 });
    const asked: Array<{ dx: number; dy: number }> = [];
    const anchors = ["topLeft", "right", "bottom", "topRight", "bottomLeft", "bottomRight"] as const;
    for (const anchor of anchors) {
      const target = fakeElement(box, [veil]);
      await expect(probe.click({ element: target, anchor })).rejects.toBeInstanceOf(
        TargetCoveredError,
      );
      asked.push(...target.hitTests);
    }
    // The far edges are the last pixel inside: width - 1, height - 1.
    expect(asked).toEqual([
      { dx: 0, dy: 0 },
      { dx: 79, dy: 20 },
      { dx: 40, dy: 39 },
      { dx: 79, dy: 0 },
      { dx: 0, dy: 39 },
      { dx: 79, dy: 39 },
    ]);
  });

  it("does not ask a target that cannot run code in the page", async () => {
    // A hand-written `HasBoundingBox`: nothing to ask with, so it is aimed at
    // from its box alone, as before #19.
    const page = new FakePage();
    await probeOn(page).click({ boundingBox: async () => box });
    expect(page.kinds().slice(-2)).toEqual(["down", "up"]);
  });

  it("re-resolves the target while it waits, in case the cover moved it", async () => {
    const page = new FakePage();
    let calls = 0;
    let answered = 0;
    const moving = {
      boundingBox: async () => {
        calls += 1;
        return calls === 1 ? box : { ...box, x: 300 };
      },
      evaluate: async <R, Arg>(_run: unknown, _arg: Arg): Promise<R> =>
        (answered++ === 0 ? veil : null) as R,
    };
    await probeOn(page).click(moving);
    expect(page.moves().at(-1)).toEqual({ x: 340, y: 120 });
  });
});
