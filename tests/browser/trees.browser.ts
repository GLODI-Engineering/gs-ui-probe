/**
 * The hit test inside a shadow root and inside an iframe (#32).
 *
 * #33's hit test asks `elementFromPoint` in the target's own tree, because
 * `document.elementFromPoint` stops at the outermost shadow host and cannot
 * see into a frame at all. Both branches were written from the specification;
 * these tests measure them. Each case is a press that must land and a press
 * that must be refused, and the refusals name the cover, so a hit test asked
 * in the wrong tree fails here rather than refusing for the wrong reason.
 *
 * The iframe sits away from the top-left corner with a border and padding:
 * a point taken in the wrong frame's coordinates lands somewhere else.
 */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { Probe, anchorPoint } from "../../src/index.js";
import type { PageLike } from "../../src/index.js";
import { clearEvents, openFixture } from "./fixture.js";

function probeFor(page: Page): Probe {
  const pageLike: PageLike = page;
  return new Probe(pageLike, { settleMs: 5, coveredWaitMs: 200 });
}

type PressWindow = Window & { __treePresses?: Array<{ type: string; target: string }> };

/**
 * Record presses in the target's own window, by the innermost element the
 * event reached. The fixture's log cannot: it sees a press in the shadow
 * root as a press on the host, and none at all inside the iframe.
 */
async function watchPresses(target: Locator): Promise<void> {
  await target.evaluate((element) => {
    const view = element.ownerDocument.defaultView as PressWindow;
    view.__treePresses = [];
    for (const type of ["mousedown", "mouseup", "click"]) {
      view.addEventListener(
        type,
        (event) => {
          const first = event.composedPath()[0] as Element | undefined;
          view.__treePresses!.push({ type, target: first?.id || first?.localName || "?" });
        },
        true,
      );
    }
  });
}

async function pressesIn(target: Locator): Promise<Array<{ type: string; target: string }>> {
  return await target.evaluate(
    (element) => (element.ownerDocument.defaultView as PressWindow).__treePresses ?? [],
  );
}

/** What the top document's own hit test finds at `point`, by id or tag. */
async function topHitAt(page: Page, point: { x: number; y: number }): Promise<string | null> {
  return await page.evaluate(({ x, y }) => {
    const found = document.elementFromPoint(x, y);
    return found ? found.id || found.localName : null;
  }, point);
}

async function showVeil(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.getElementById("veil")!.style.display = "block";
  });
}

/** Run `probe.click` and return what it threw, or `undefined`. */
async function clickError(probe: Probe, target: Locator): Promise<unknown> {
  return await probe.click(target).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

function expectCovered(error: unknown, covering: string): void {
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe("TargetCoveredError");
  expect((error as { covering?: string }).covering).toBe(covering);
  expect((error as { contains?: boolean }).contains).toBe(false);
  expect((error as Error).message).toContain(covering);
}

const CLICKED = [
  { type: "mousedown", target: "" },
  { type: "mouseup", target: "" },
  { type: "click", target: "" },
];
function clicked(id: string): Array<{ type: string; target: string }> {
  return CLICKED.map((press) => ({ ...press, target: id }));
}

test.beforeEach(async ({ page }) => {
  await openFixture(page);
});

test.describe("a target inside an open shadow root", () => {
  const button = (page: Page): Locator => page.locator("#shadow-button");

  test("is pressed when nothing covers it", async ({ page }) => {
    const target = button(page);
    const box = (await target.boundingBox())!;
    // The premise: the document's own hit test stops at the host, so a hit
    // test asked of `document` would refuse this press, naming the host.
    expect(await topHitAt(page, anchorPoint(box, "center"))).toBe("shadow-host");

    await watchPresses(target);
    await probeFor(page).click(target);

    expect(await pressesIn(target)).toEqual(clicked("shadow-button"));
  });

  test("is refused under a cover inside the same shadow root", async ({ page }) => {
    const target = button(page);
    await target.evaluate((element) => {
      const cover = element.ownerDocument.createElement("div");
      cover.id = "shadow-cover";
      cover.style.cssText = "position: absolute; inset: 0;";
      element.parentNode!.appendChild(cover);
    });
    const box = (await target.boundingBox())!;
    // Invisible to the document, which still answers with the host.
    expect(await topHitAt(page, anchorPoint(box, "center"))).toBe("shadow-host");

    await watchPresses(target);
    const error = await clickError(probeFor(page), target);

    expectCovered(error, "div#shadow-cover");
    expect(await pressesIn(target)).toEqual([]);
  });

  test("is refused under a cover in the document outside it", async ({ page }) => {
    const target = button(page);
    await showVeil(page);

    await watchPresses(target);
    await clearEvents(page);
    const error = await clickError(probeFor(page), target);

    expectCovered(error, "div#veil");
    expect(await pressesIn(target)).toEqual([]);
  });
});

test.describe("a target inside an iframe", () => {
  const frame = (page: Page) => page.frameLocator("#frame");
  const button = (page: Page): Locator => frame(page).locator("#frame-button");

  test("is pressed when nothing covers it", async ({ page }) => {
    const target = button(page);
    const box = (await target.boundingBox())!;
    // The premise: the box is in the top frame's viewport, far from the
    // corner, so it is nowhere near the same numbers in the frame's own.
    expect(box.x).toBeGreaterThan(300);
    expect(box.y).toBeGreaterThan(300);
    expect(await topHitAt(page, anchorPoint(box, "center"))).toBe("frame");

    await watchPresses(target);
    await probeFor(page).click(target);

    expect(await pressesIn(target)).toEqual(clicked("frame-button"));
  });

  test("is refused under a cover inside the iframe", async ({ page }) => {
    const target = button(page);
    await target.evaluate((element) => {
      const cover = element.ownerDocument.createElement("div");
      cover.id = "frame-cover";
      cover.style.cssText = "position: fixed; inset: 0;";
      element.ownerDocument.body.appendChild(cover);
    });

    await watchPresses(target);
    const error = await clickError(probeFor(page), target);

    expectCovered(error, "div#frame-cover");
    expect(await pressesIn(target)).toEqual([]);
  });
});
