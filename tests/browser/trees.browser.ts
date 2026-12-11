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

/**
 * #37. An iframe under a CSS transform. Its box in the top page is the
 * transformed one, while its content keeps its own, untransformed
 * coordinates, so a point carried between the two by adding offsets lands
 * somewhere else: inward, a press aimed at the right of the button is tested
 * at the left of it; outward, a point inside the frame is asked of the top
 * page as if the frame were full size.
 *
 * The frame is scaled to half size from its top-left corner, has a border and
 * padding like `#frame`, and holds a 120 x 40 button 40 px in and 30 px down.
 */
test.describe("a target inside a scaled iframe", () => {
  const button = (page: Page): Locator => page.frameLocator("#scaled-frame").locator("#scaled-button");

  test.beforeEach(async ({ page }) => {
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.id = "scaled-frame";
      frame.title = "scaled frame";
      frame.style.cssText =
        "position: absolute; left: 620px; top: 330px; width: 220px; height: 110px;" +
        " border: 3px solid #888; padding: 7px; transform: scale(0.5); transform-origin: 0 0;";
      frame.srcdoc =
        "<!doctype html><body style='margin: 0; padding: 30px 0 0 40px'>" +
        "<button id='scaled-button' type='button' style='width: 120px; height: 40px'>Scaled</button></body>";
      document.body.appendChild(frame);
    });
    await button(page).waitFor();
  });

  test("is pressed when nothing covers it", async ({ page }) => {
    const target = button(page);
    const box = (await target.boundingBox())!;
    // The premise: Playwright reports the scaled box.
    expect(box.width).toBeCloseTo(60, 0);
    expect(await topHitAt(page, anchorPoint(box, "center"))).toBe("scaled-frame");

    await watchPresses(target);
    await probeFor(page).click(target);
    expect(await pressesIn(target)).toEqual(clicked("scaled-button"));
  });

  test("is pressed at its right edge beside a cover over its left half", async ({ page }) => {
    // Inward: the cover, inside the frame, spans the button's left half in
    // the frame's own pixels. The right anchor is 59 px into the 60 px box on
    // screen, which is 118 px into the button in the frame: clear of it.
    const target = button(page);
    await target.evaluate((element) => {
      const cover = element.ownerDocument.createElement("div");
      cover.id = "half-cover";
      cover.style.cssText = "position: fixed; left: 40px; top: 30px; width: 60px; height: 40px;";
      element.ownerDocument.body.appendChild(cover);
    });

    await watchPresses(target);
    await probeFor(page).click({ element: target, anchor: "right" });
    expect(await pressesIn(target)).toEqual(clicked("scaled-button"));
  });

  test("is pressed beside a cover in the top page over the frame's lower part", async ({
    page,
  }) => {
    // Outward: the cover is in the top page, over the scaled frame below the
    // button and clear of it. Carried out at full size — the border, padding
    // and the button's own offset not halved — the button's centre is asked
    // about a point 20 px too low, under this cover.
    const target = button(page);
    const box = (await target.boundingBox())!;
    const frameBox = (await page.locator("#scaled-frame").boundingBox())!;
    await page.evaluate(
      ({ left, top, width, height }) => {
        const cover = document.createElement("div");
        cover.id = "low-cover";
        cover.style.cssText =
          `position: fixed; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;`;
        document.body.appendChild(cover);
      },
      {
        left: frameBox.x,
        top: box.y + box.height + 2,
        width: frameBox.width,
        height: frameBox.y + frameBox.height - (box.y + box.height + 2),
      },
    );
    expect(await topHitAt(page, anchorPoint(box, "center"))).toBe("scaled-frame");

    await watchPresses(target);
    await probeFor(page).click(target);
    expect(await pressesIn(target)).toEqual(clicked("scaled-button"));
  });

  test("is refused under a cover in the top page over the button", async ({ page }) => {
    const target = button(page);
    await showVeil(page);
    // Above the frame, which was appended after it and would otherwise paint
    // over it.
    await page.evaluate(() => {
      document.getElementById("veil")!.style.zIndex = "1";
    });
    const box = (await target.boundingBox())!;
    expect(await topHitAt(page, anchorPoint(box, "center"))).toBe("veil");
    await watchPresses(target);
    const error = await clickError(probeFor(page), target);
    expectCovered(error, "div#veil");
    expect(await pressesIn(target)).toEqual([]);
  });

  test("is refused under a cover inside the frame over the point pressed", async ({ page }) => {
    // The other side of the inward case: the cover is over the button's right
    // half in the frame, and the right anchor presses there.
    const target = button(page);
    await target.evaluate((element) => {
      const cover = element.ownerDocument.createElement("div");
      cover.id = "right-half-cover";
      cover.style.cssText = "position: fixed; left: 100px; top: 30px; width: 60px; height: 40px;";
      element.ownerDocument.body.appendChild(cover);
    });

    await watchPresses(target);
    const error = await probeFor(page)
      .click({ element: target, anchor: "right" })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expectCovered(error, "div#right-half-cover");
    expect(await pressesIn(target)).toEqual([]);
  });

  test("is pressed beside a cover in a middle frame, when nested one frame deeper", async ({
    page,
  }) => {
    // Every frame but the outermost is carried out by arithmetic, not by the
    // press point, so it needs a page of its own between the scaled frame and
    // the top: the same scaled frame, inside an ordinary iframe, with the
    // cover in that middle document below the button.
    await page.evaluate(async () => {
      const outer = document.createElement("iframe");
      outer.id = "middle-frame";
      outer.style.cssText =
        "position: absolute; left: 560px; top: 380px; width: 300px; height: 200px; border: 0;";
      document.body.appendChild(outer);
      await new Promise((done) => setTimeout(done, 0));
      const middle = outer.contentDocument!;
      middle.body.style.margin = "0";
      const inner = middle.createElement("iframe");
      inner.id = "deep-frame";
      inner.style.cssText =
        "position: absolute; left: 20px; top: 20px; width: 220px; height: 110px;" +
        " border: 3px solid #888; padding: 7px; transform: scale(0.5); transform-origin: 0 0;";
      inner.srcdoc =
        "<!doctype html><body style='margin: 0; padding: 30px 0 0 40px'>" +
        "<button id='deep-button' type='button' style='width: 120px; height: 40px'>Deep</button></body>";
      middle.body.appendChild(inner);
    });
    const deep = page.frameLocator("#middle-frame").frameLocator("#deep-frame");
    const target = deep.locator("#deep-button");
    await target.waitFor();
    // In the middle frame's own pixels, the scaled frame starts at (20, 20)
    // and the button ends 25 + 20 = 45 px down; the cover starts below that.
    await page.frameLocator("#middle-frame").locator("body").evaluate((body) => {
      const cover = body.ownerDocument.createElement("div");
      cover.id = "middle-cover";
      cover.style.cssText = "position: absolute; left: 20px; top: 67px; width: 123px; height: 20px;";
      body.appendChild(cover);
    });

    await watchPresses(target);
    await probeFor(page).click(target);
    expect(await pressesIn(target)).toEqual(clicked("deep-button"));
  });
});

/**
 * #44. An iframe rotated or skewed. Its box in the top page is then the
 * bounding box of a turned shape, and a point carried in as a fraction of
 * that box agrees with the frame's own coordinates at the centre only. Each
 * press here is off-centre, beside a cover inside the frame or under it, and
 * the cover is placed so that a point carried by the box lands on the other
 * side of it: the clear press would be refused and the covered one let
 * through. Only the frame's real transform tells the two apart.
 *
 * Both frames hold the same 120 x 40 button 40 px in and 30 px down, inside a
 * 3 px border and 7 px padding, so the button's top-left corner is at
 * (50, 40) in the frame's border box.
 */
function addTurnedFrame(page: Page, id: string, css: string): Promise<void> {
  return page.evaluate(
    ({ id, css }) => {
      const frame = document.createElement("iframe");
      frame.id = id;
      frame.style.cssText = `position: absolute; width: 220px; height: 110px; border: 3px solid #888; padding: 7px; ${css}`;
      frame.srcdoc =
        "<!doctype html><body style='margin: 0; padding: 30px 0 0 40px'>" +
        `<button id='${id}-button' type='button' style='width: 120px; height: 40px'>Turned</button></body>`;
      document.body.appendChild(frame);
    },
    { id, css },
  );
}

/** A cover inside the target's frame, in its own pixels. */
async function coverInFrame(
  target: Locator,
  id: string,
  rect: { left: number; top: number; width: number; height: number },
): Promise<void> {
  await target.evaluate(
    (element, { id, rect }) => {
      const cover = element.ownerDocument.createElement("div");
      cover.id = id;
      cover.style.cssText =
        `position: fixed; left: ${rect.left}px; top: ${rect.top}px;` +
        ` width: ${rect.width}px; height: ${rect.height}px;`;
      element.ownerDocument.body.appendChild(cover);
    },
    { id, rect },
  );
}

test.describe("a target inside a rotated iframe", () => {
  // rotate(90deg) about the frame's centre: the 240 x 130 border box at
  // (600, 200) stands on end, and the button with it. A button-local
  // (u, v) is drawn at (745 - v, 195 + u): its left end is at the
  // top of its 40 x 120 box on screen. The press is 10 px down from that
  // top, which is 10 px in from the button's left end, half-way across it.
  // Carried in by the box instead, it would be 60 px in and 3 px down.
  const button = (page: Page): Locator => page.frameLocator("#turned-frame").locator("#turned-frame-button");
  const offCentre = (page: Page) => ({ element: button(page), anchor: "top" as const, offset: { y: 10 } });

  test.beforeEach(async ({ page }) => {
    await addTurnedFrame(page, "turned-frame", "left: 600px; top: 200px; transform: rotate(90deg);");
    await button(page).waitFor();
  });

  test("is pressed off-centre beside a cover over the rest of it", async ({ page }) => {
    const target = button(page);
    const box = (await target.boundingBox())!;
    // The premise: Playwright reports the turned box, standing on end.
    expect(box.width).toBeCloseTo(40, 0);
    expect(box.height).toBeCloseTo(120, 0);
    // Over the button from 30 px in to its right end, in the frame's pixels.
    await coverInFrame(target, "end-cover", { left: 70, top: 30, width: 90, height: 40 });

    await watchPresses(target);
    await probeFor(page).click(offCentre(page));
    expect(await pressesIn(target)).toEqual(clicked("turned-frame-button"));
  });

  test("is refused off-centre under a cover over its left end", async ({ page }) => {
    const target = button(page);
    await coverInFrame(target, "start-cover", { left: 40, top: 30, width: 30, height: 40 });

    await watchPresses(target);
    const error = await probeFor(page)
      .click(offCentre(page))
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expectCovered(error, "div#start-cover");
    expect(await pressesIn(target)).toEqual([]);
  });

  test("is refused under the same cover when the turn is on a wrapper's rotate property", async ({
    page,
  }) => {
    // The same picture drawn another way: the frame untransformed, inside a
    // wrapper of its size turned by the `rotate` property, which the
    // computed `transform` does not include.
    await page.evaluate(() => {
      const frame = document.getElementById("turned-frame")!;
      const wrapper = document.createElement("div");
      wrapper.id = "turned-wrapper";
      wrapper.style.cssText = "position: absolute; left: 600px; top: 200px; width: 240px; height: 130px; rotate: 90deg;";
      frame.style.left = "0";
      frame.style.top = "0";
      frame.style.transform = "none";
      document.body.appendChild(wrapper);
      wrapper.appendChild(frame);
    });
    const target = button(page);
    await target.waitFor();
    await coverInFrame(target, "start-cover", { left: 40, top: 30, width: 30, height: 40 });

    await watchPresses(target);
    const error = await probeFor(page)
      .click(offCentre(page))
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expectCovered(error, "div#start-cover");
    expect(await pressesIn(target)).toEqual([]);
  });

  test("is pressed beside a cover in a middle frame, when nested one frame deeper", async ({
    page,
  }) => {
    // Outward. The same rotated frame at (20, 100) inside an ordinary iframe;
    // the press is at (145, 105) in the middle frame's pixels. The cover there
    // spans the rotated frame from 115 px down: clear of the press, and over
    // the point (135, 125) where scaling by the boxes' ratios carries it.
    await page.evaluate(async () => {
      const outer = document.createElement("iframe");
      outer.id = "turned-middle";
      outer.style.cssText = "position: absolute; left: 560px; top: 120px; width: 260px; height: 320px; border: 0;";
      document.body.appendChild(outer);
      await new Promise((done) => setTimeout(done, 0));
      const middle = outer.contentDocument!;
      middle.body.style.margin = "0";
      const inner = middle.createElement("iframe");
      inner.id = "turned-deep";
      inner.style.cssText =
        "position: absolute; left: 20px; top: 100px; width: 220px; height: 110px;" +
        " border: 3px solid #888; padding: 7px; transform: rotate(90deg);";
      inner.srcdoc =
        "<!doctype html><body style='margin: 0; padding: 30px 0 0 40px'>" +
        "<button id='turned-deep-button' type='button' style='width: 120px; height: 40px'>Deep</button></body>";
      middle.body.appendChild(inner);
      const cover = middle.createElement("div");
      cover.id = "turned-middle-cover";
      cover.style.cssText = "position: absolute; left: 75px; top: 115px; width: 130px; height: 170px;";
      middle.body.appendChild(cover);
    });
    const target = page.frameLocator("#turned-middle").frameLocator("#turned-deep").locator("#turned-deep-button");
    await target.waitFor();

    await watchPresses(target);
    await probeFor(page).click({ element: target, anchor: "top", offset: { y: 10 } });
    expect(await pressesIn(target)).toEqual(clicked("turned-deep-button"));
  });
});

test.describe("a target inside a skewed iframe", () => {
  // skewY(30deg) from the frame's top-left corner at (600, 120): a point at
  // (X, Y) in the border box is drawn at (600 + X, 120 + Y + X tan 30deg),
  // so the button's right end is drawn lower than its left. Each press is
  // aimed at a button-local point through that formula.
  const L = 600;
  const T = 120;
  const button = (page: Page): Locator => page.frameLocator("#skewed-frame").locator("#skewed-frame-button");
  const at = async (target: Locator, u: number, v: number) => {
    const box = (await target.boundingBox())!;
    const X = 50 + u;
    const Y = 40 + v;
    const x = L + X;
    const y = T + Y + X * Math.tan(Math.PI / 6);
    return { element: target, anchor: "topLeft" as const, offset: { x: x - box.x, y: y - box.y } };
  };

  test.beforeEach(async ({ page }) => {
    await addTurnedFrame(
      page,
      "skewed-frame",
      `left: ${L}px; top: ${T}px; transform: skewY(30deg); transform-origin: 0 0;`,
    );
    await button(page).waitFor();
  });

  test("is pressed at its right end beside a cover below the point", async ({ page }) => {
    // At (110, 5). Carried in by the box, it would be (110, 25): under this
    // cover over the lower half of the button's right end.
    const target = button(page);
    await coverInFrame(target, "skew-low-cover", { left: 130, top: 50, width: 30, height: 20 });

    await watchPresses(target);
    await probeFor(page).click(await at(target, 110, 5));
    expect(await pressesIn(target)).toEqual(clicked("skewed-frame-button"));
  });

  test("is refused at its left end under a cover over the point", async ({ page }) => {
    // At (10, 30), under a cover over the lower half of the left end. Carried
    // in by the box, it would be (10, 13): above the cover, and let through.
    const target = button(page);
    await coverInFrame(target, "skew-left-cover", { left: 40, top: 50, width: 30, height: 20 });

    await watchPresses(target);
    const error = await probeFor(page)
      .click(await at(target, 10, 30))
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expectCovered(error, "div#skew-left-cover");
    expect(await pressesIn(target)).toEqual([]);
  });
});
