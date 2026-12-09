/**
 * A target with an ordinary box that a click at its centre still misses (#19).
 *
 * #16 refused the targets whose box says they cannot be hit. These are the
 * ones whose box says nothing: a 40 x 40 element clipped to nothing, or one
 * under a full-page cover. Before #19 both clicks landed on another element
 * and `probe.click` returned normally. Only a browser can establish either
 * half of that — what the box is, and where the press goes — so this lives
 * in the browser suite.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Probe, anchorPoint, isTracedError } from "../../src/index.js";
import type { PageLike, ProbeOptions } from "../../src/index.js";
import { clearEvents, loggedEvents, openFixture, sequence, strokes } from "./fixture.js";

/** Short settle, and a short wait for a cover to clear where none will. */
function probeFor(page: Page, options: ProbeOptions = {}): Probe {
  const pageLike: PageLike = page;
  return new Probe(pageLike, { settleMs: 5, ...options });
}

/** What the page would deliver a press at `point` to, by id or tag. */
async function hitAt(page: Page, point: { x: number; y: number }): Promise<string | null> {
  return await page.evaluate(({ x, y }) => {
    const found = document.elementFromPoint(x, y);
    return found ? found.id || found.nodeName.toLowerCase() : null;
  }, point);
}

async function showVeil(page: Page, style: Record<string, string> = {}): Promise<void> {
  await page.evaluate((extra) => {
    const veil = document.getElementById("veil")!;
    veil.style.display = "block";
    Object.assign(veil.style, extra);
  }, style);
}

/** The pointer may travel to a covered target; it may not press there. */
function presses(events: Array<{ type: string }>): string[] {
  return sequence(events as never, "mousedown", "mouseup", "click", "dblclick");
}

test.beforeEach(async ({ page }) => {
  await openFixture(page);
});

test("a clipped-away target with a whole box is refused, naming what is there", async ({
  page,
}) => {
  const probe = probeFor(page, { coveredWaitMs: 200 });
  const clipped = page.locator("#clipped-box");

  // The premise: `clip-path: inset(50%)` leaves the box Chromium reports
  // untouched, so #16's zero-area rule cannot see it.
  const box = await clipped.boundingBox();
  expect(box).toMatchObject({ width: 40, height: 40 });
  // And the press at its centre would go to the parent.
  expect(await hitAt(page, anchorPoint(box!, "center"))).toBe("column");

  await clearEvents(page);
  const error = await probe.click(clipped).catch((thrown: unknown) => thrown);

  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe("TargetCoveredError");
  expect((error as { covering?: string }).covering).toBe("div#column");
  expect((error as Error).message).toMatch(/div#column/);
  expect((error as Error).message).toMatch(/contains it/);
  // Nothing was pressed: the pointer went there, and stopped.
  expect(presses(await loggedEvents(page))).toEqual([]);
});

test("a target under a full-page overlay is refused, and nothing is pressed", async ({
  page,
}) => {
  const probe = probeFor(page, { coveredWaitMs: 200 });
  const button = page.locator("#target-button");
  await showVeil(page);

  const box = await button.boundingBox();
  expect(box).toMatchObject({ width: 140, height: 48 });
  expect(await hitAt(page, anchorPoint(box!, "center"))).toBe("veil");

  await clearEvents(page);
  const error = await probe.click(button).catch((thrown: unknown) => thrown);

  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe("TargetCoveredError");
  expect((error as { covering?: string }).covering).toBe("div#veil");
  expect((error as Error).message).toMatch(/div#veil/);
  expect((error as Error).message).toMatch(/200 ms/);
  expect(presses(await loggedEvents(page))).toEqual([]);

  // The trace says which action it was, as #17 promised it would.
  expect(isTracedError(error) && error.probeAction.action.kind).toBe("click");
  expect(probe.trace.format()).toMatch(/click .*<-- FAILED/);

  // The other press-shaped actions are refused the same way.
  await clearEvents(page);
  await expect(probe.doubleClick(button)).rejects.toThrow(/div#veil/);
  await expect(probe.rightClick(button)).rejects.toThrow(/div#veil/);
  expect(presses(await loggedEvents(page))).toEqual([]);
});

test("a drag that would start on a cover is refused before the press", async ({ page }) => {
  const probe = probeFor(page, { coveredWaitMs: 200 });
  const canvas = page.locator("#canvas");
  const box = (await canvas.boundingBox())!;
  await showVeil(page);

  await clearEvents(page);
  await expect(
    probe.drag(canvas, { x: box.x + 30, y: box.y + 30 }),
  ).rejects.toThrow(/div#veil/);
  expect(presses(await loggedEvents(page))).toEqual([]);
  expect(await strokes(page)).toEqual([]);
});

test("a cover that clears within the wait is waited out, and the click lands", async ({
  page,
}) => {
  // The default wait: a transient cover is routine, and this is the case
  // the wait exists for.
  const probe = probeFor(page);
  await showVeil(page);
  await page.evaluate(() => {
    setTimeout(() => {
      document.getElementById("veil")!.style.display = "none";
    }, 300);
  });

  await clearEvents(page);
  await probe.click(page.locator("#target-button"));

  const events = await loggedEvents(page);
  expect(presses(events)).toEqual(["mousedown", "mouseup", "click"]);
  expect(events.filter((event) => event.type === "mousedown").map((event) => event.target)).toEqual([
    "target-button",
  ]);
});

test("a hit on a descendant is a hit on the target", async ({ page }) => {
  const probe = probeFor(page, { coveredWaitMs: 200 });
  const button = page.locator("#labelled-button");
  const box = (await button.boundingBox())!;
  // The premise: what is at the button's centre is its label, not the button.
  expect(await hitAt(page, anchorPoint(box, "center"))).toBe("button-label");

  await clearEvents(page);
  await probe.click(button);

  const [down] = (await loggedEvents(page)).filter((event) => event.type === "mousedown");
  expect(down?.target).toBe("button-label");
});

test("a cover with pointer-events: none is not a cover, and is clicked through", async ({
  page,
}) => {
  const probe = probeFor(page, { coveredWaitMs: 200 });
  const button = page.locator("#target-button");
  await showVeil(page, { pointerEvents: "none" });

  // The premise, measured rather than assumed: `elementFromPoint` skips an
  // element the pointer passes through, so the hit test agrees with the press.
  const box = (await button.boundingBox())!;
  expect(await hitAt(page, anchorPoint(box, "center"))).toBe("target-button");

  await clearEvents(page);
  await probe.click(button);

  const [down] = (await loggedEvents(page)).filter((event) => event.type === "mousedown");
  expect(down?.target).toBe("target-button");
});
