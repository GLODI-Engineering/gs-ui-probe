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
import { clearEvents, loggedEvents, openFixture, sequence } from "./fixture.js";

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

  test("is refused under a cover in the outer document, over the iframe", async ({ page }) => {
    const target = button(page);
    await showVeil(page);
    const box = (await target.boundingBox())!;
    const centre = anchorPoint(box, "center");
    // The premise, both halves: the top document delivers the press to the
    // veil, while the frame's own hit test, which cannot see the veil, still
    // answers with the button.
    expect(await topHitAt(page, centre)).toBe("veil");
    expect(
      await target.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const found = element.ownerDocument.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return found?.id ?? null;
      }),
    ).toBe("frame-button");

    await watchPresses(target);
    await clearEvents(page);
    const error = await clickError(probeFor(page), target);

    expectCovered(error, "div#veil");
    expect(await pressesIn(target)).toEqual([]);
    expect(sequence(await loggedEvents(page), "mousedown", "mouseup", "click")).toEqual([]);
  });

  test("is pressed beside a cover over the same iframe that stops short of it", async ({
    page,
  }) => {
    const target = button(page);
    const box = (await target.boundingBox())!;
    const frameBox = (await page.locator("#frame").boundingBox())!;
    // A cover in the top page over the iframe's left part, ending one pixel
    // before the button. The press is aimed 3 px inside the button's left
    // edge, so a point carried out of the frame without its 3 px border and
    // 7 px padding lands on the cover; the right one lands beside it.
    await page.evaluate(
      ({ left, top, width, height }) => {
        const cover = document.createElement("div");
        cover.id = "side-cover";
        cover.style.cssText =
          `position: fixed; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;`;
        document.body.appendChild(cover);
      },
      { left: frameBox.x, top: frameBox.y, width: box.x - 1 - frameBox.x, height: frameBox.height },
    );
    const aim = { element: target, anchor: "left" as const, offset: { x: 3 } };
    expect(await topHitAt(page, { x: box.x + 3, y: box.y + box.height / 2 })).toBe("frame");
    expect(await topHitAt(page, { x: box.x + 3 - 10, y: box.y + box.height / 2 })).toBe(
      "side-cover",
    );

    await watchPresses(target);
    await probeFor(page).click(aim);

    expect(await pressesIn(target)).toEqual(clicked("frame-button"));
  });
});

/**
 * #36. The hit test walks up from what `elementFromPoint` found to see whether
 * it is the target or inside it, through `parentNode` alone. It used to step
 * from a shadow root to its host as well, for "a hit inside the target's own
 * shadow root"; measured, nothing reached that step, because the tree asked
 * retargets its answer into itself. These are the cases where a host step
 * could have mattered, each pressed, so the walk is pinned rather than
 * assumed: a hit inside the target's own shadow root, inside a shadow root
 * nested in the target's, on a slotted child, and inside a closed root.
 */
test.describe("the walk from the hit to the target", () => {
  async function build(page: Page, html: string, setup: string): Promise<void> {
    await page.evaluate(
      ({ html, setup }) => {
        const holder = document.createElement("div");
        holder.id = "walk-holder";
        holder.style.cssText = "position: absolute; left: 620px; top: 460px;";
        holder.innerHTML = html;
        document.body.appendChild(holder);
        new Function("holder", setup)(holder);
      },
      { html, setup },
    );
  }

  async function pressLands(page: Page, target: Locator, expected: string): Promise<void> {
    await watchPresses(target);
    await probeFor(page).click(target);
    expect((await pressesIn(target)).map((press) => press.target)).toEqual([
      expected,
      expected,
      expected,
    ]);
  }

  test("a shadow host is pressed through the content of its own shadow root", async ({ page }) => {
    // `#shadow-host`'s centre is `#shadow-button`, inside its shadow root.
    await pressLands(page, page.locator("#shadow-host"), "shadow-button");
  });

  test("a target in a shadow root is pressed through a shadow root nested in it", async ({
    page,
  }) => {
    await build(
      page,
      '<div id="outer-host"></div>',
      `const outer = holder.querySelector("#outer-host").attachShadow({ mode: "open" });
       outer.innerHTML = '<div id="walk-target" style="width: 120px; height: 40px"><span id="inner-host"></span></div>';
       const inner = outer.querySelector("#inner-host").attachShadow({ mode: "open" });
       inner.innerHTML = '<span id="inner-fill" style="display: block; width: 120px; height: 40px"></span>';`,
    );
    await pressLands(page, page.locator("#walk-target"), "inner-fill");
  });

  const slotted = async (page: Page): Promise<void> =>
    await build(
      page,
      '<div id="slot-host"><button id="slotted" type="button" style="width: 120px; height: 40px">Slotted</button></div>',
      `holder.querySelector("#slot-host").attachShadow({ mode: "open" }).innerHTML =
         '<div id="slot-frame"><slot></slot></div>';`,
    );

  test("a slotted child is pressed through the slot", async ({ page }) => {
    await slotted(page);
    await pressLands(page, page.locator("#slotted"), "slotted");
  });

  test("a host is pressed through its slotted child", async ({ page }) => {
    await slotted(page);
    await pressLands(page, page.locator("#slot-host"), "slotted");
  });

  test("a host with a closed shadow root is pressed through its content", async ({ page }) => {
    await build(
      page,
      '<div id="closed-host"></div>',
      `holder.querySelector("#closed-host").attachShadow({ mode: "closed" }).innerHTML =
         '<div id="closed-fill" style="width: 120px; height: 40px"></div>';`,
    );
    // A closed root hides its content from the event path too, so the
    // innermost element a listener in the document can see is the host.
    await pressLands(page, page.locator("#closed-host"), "closed-host");
  });
});
