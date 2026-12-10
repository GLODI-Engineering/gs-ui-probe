/**
 * Where each anchor's press lands (#31).
 *
 * A browser hit-tests a box as half-open: its start is inside it, and
 * `x + width` is the first pixel of whatever comes next. So the far-edge
 * anchors — `right`, `bottom` and the corners on them — must aim at the last
 * pixel inside, or a press "on the right edge" of an element arrives on its
 * neighbour and is reported as a success. Only a browser can say where a
 * coordinate lands, so this is asked of Chromium twice for every anchor: what
 * `elementFromPoint` returns there, and which element the `mousedown`
 * reached.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Probe, anchorPoint } from "../../src/index.js";
import type { Anchor, PageLike } from "../../src/index.js";
import { clearEvents, loggedEvents, openFixture } from "./fixture.js";

const FAR_EDGE: Anchor[] = ["right", "bottom", "topRight", "bottomLeft", "bottomRight"];
const NEAR_EDGE: Anchor[] = ["center", "top", "left", "topLeft"];

function probeFor(page: Page): Probe {
  const pageLike: PageLike = page;
  return new Probe(pageLike, { settleMs: 5, coveredWaitMs: 0 });
}

async function topHitAt(page: Page, point: { x: number; y: number }): Promise<string | null> {
  return await page.evaluate(({ x, y }) => {
    const found = document.elementFromPoint(x, y);
    return found ? found.id || found.localName : null;
  }, point);
}

test.beforeEach(async ({ page }) => {
  await openFixture(page);
});

// The three ordinary elements of the fixture, then the two smallest boxes a
// far edge can have: one whole pixel, and a speck under a pixel on both sides
// (plus the 0.4 px sliver), where the far edge is clamped onto the start.
const TARGETS = ["target-button", "canvas", "text-input", "pixel-box", "speck-box", "sliver-box"];
for (const id of TARGETS) {
  for (const anchor of [...FAR_EDGE, ...NEAR_EDGE]) {
    test(`the ${anchor} anchor of #${id} presses #${id}`, async ({ page }) => {
      const element = page.locator(`#${id}`);
      const box = await element.boundingBox();
      expect(box).not.toBeNull();
      if (!box) return;

      const point = anchorPoint(box, anchor);
      // Inside the half-open box, which is what the hit test then asks about.
      expect(point.x).toBeGreaterThanOrEqual(box.x);
      expect(point.y).toBeGreaterThanOrEqual(box.y);
      expect(point.x).toBeLessThan(box.x + box.width);
      expect(point.y).toBeLessThan(box.y + box.height);
      expect(await topHitAt(page, point)).toBe(id);

      await clearEvents(page);
      await probeFor(page).click({ element, anchor, as: id });
      const [down] = (await loggedEvents(page)).filter((event) => event.type === "mousedown");
      expect(down?.target).toBe(id);
    });
  }
}

test("a far-edge anchor is hit-tested like any press, and refused under a cover", async ({
  page,
}) => {
  // Before #31 a far-edge anchor sat outside the box and the hit test let it
  // through unasked; it now lands inside, so a cover over it is seen.
  await page.evaluate(() => {
    document.getElementById("veil")!.style.display = "block";
  });
  const probe = probeFor(page);
  for (const anchor of FAR_EDGE) {
    await clearEvents(page);
    const target = { element: page.locator("#target-button"), anchor };
    await expect(probe.click(target)).rejects.toThrow(/div#veil/);
    const downs = (await loggedEvents(page)).filter((event) => event.type === "mousedown");
    expect(downs).toEqual([]);
  }
});

test("an offset from a far-edge anchor still aims beside the element", async ({ page }) => {
  // `{ anchor: "right", offset: { x: 12 } }` is outside the box on purpose: a
  // position the caller worked out, which the hit test leaves alone.
  const button = page.locator("#target-button");
  const box = (await button.boundingBox())!;
  await clearEvents(page);
  await probeFor(page).click({ element: button, anchor: "right", offset: { x: 12 } });
  const [down] = (await loggedEvents(page)).filter((event) => event.type === "mousedown");
  expect(down?.target).toBe("row");
  expect(down?.x).toBe(Math.round(box.x + box.width - 1 + 12));
});
