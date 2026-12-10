/**
 * What a real DOM makes of the pointer events `Probe` emits.
 *
 * The fast suite proves the probe called `mouse.down()` and then forty
 * `mouse.move()`s. It cannot prove that the result is a drag, because the
 * fake has no opinion about what a drag is. These tests ask Chromium.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  Probe,
  TargetHasNoAreaError,
  TargetNotVisibleError,
  anchorPoint,
  isTracedError,
} from "../../src/index.js";
import type { PageLike } from "../../src/index.js";
import { clearEvents, loggedEvents, openFixture, sequence, strokes } from "./fixture.js";

/**
 * Short settle: these tests assert on events, not on an application
 * reacting, and the default 60 ms per action adds up over fifteen tests.
 */
function probeFor(page: Page): Probe {
  // Written as an annotated assignment rather than passed straight in: this
  // line is the only place that checks a Playwright `Page` still satisfies
  // `PageLike`, which is the whole premise of the fake substituting for it.
  const pageLike: PageLike = page;
  return new Probe(pageLike, { settleMs: 5 });
}

test.beforeEach(async ({ page }) => {
  await openFixture(page);
});

test("a click arrives on the element aimed at, as down, up, click", async ({ page }) => {
  const probe = probeFor(page);
  await clearEvents(page);
  await probe.click(page.locator("#target-button"));

  const events = await loggedEvents(page);
  expect(sequence(events, "mousedown", "mouseup", "click")).toEqual([
    "mousedown",
    "mouseup",
    "click",
  ]);

  const [down] = events.filter((event) => event.type === "mousedown");
  expect(down?.target).toBe("target-button");
  expect(down?.button).toBe(0);
  // `buttons` is the bitmask of what is held *during* the event. A press
  // that reports 0 here is a press no listener treats as a press.
  expect(down?.buttons).toBe(1);
  expect(down?.detail).toBe(1);

  const [click] = events.filter((event) => event.type === "click");
  expect(click?.target).toBe("target-button");
  expect(click?.buttons).toBe(0);
});

test("the pointer travels: a long leg is many mousemoves, not one jump", async ({ page }) => {
  const probe = probeFor(page);
  await probe.moveTo({ x: 60, y: 560 });
  await clearEvents(page);
  await probe.moveTo({ x: 860, y: 560 });

  const moves = (await loggedEvents(page)).filter((event) => event.type === "mousemove");
  // 800 px at the default 24 px step. The point is the order of magnitude:
  // a UI tracking motion sees a path, not a teleport.
  expect(moves.length).toBeGreaterThan(20);
  expect(moves[0]?.x).toBeLessThan(120);
  expect(moves[moves.length - 1]).toMatchObject({ x: 860, y: 560 });

  // And the step size is a real knob, not a number only the fake observes.
  const coarse = probe.with({ stepPx: 400 });
  await coarse.moveTo({ x: 60, y: 560 });
  await clearEvents(page);
  await coarse.moveTo({ x: 860, y: 560 });
  const few = (await loggedEvents(page)).filter((event) => event.type === "mousemove");
  expect(few.length).toBeLessThan(4);
  expect(few[few.length - 1]).toMatchObject({ x: 860, y: 560 });
});

test("a drag holds the button down for the whole journey, and draws", async ({ page }) => {
  const probe = probeFor(page);
  const box = await page.locator("#canvas").boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  const from = { x: Math.round(box.x + 20), y: Math.round(box.y + 20) };
  const to = { x: Math.round(box.x + box.width - 20), y: Math.round(box.y + box.height - 20) };

  await probe.moveTo(from);
  await clearEvents(page);
  await probe.drag(from, to);

  const events = await loggedEvents(page);
  const types = events.map((event) => event.type);
  const down = types.indexOf("mousedown");
  const up = types.indexOf("mouseup");
  expect(down).toBeGreaterThanOrEqual(0);
  expect(up).toBeGreaterThan(down);

  const between = events.slice(down + 1, up);
  expect(between.length).toBeGreaterThan(10);
  expect(between.every((event) => event.type === "mousemove")).toBe(true);
  // The assertion the fake cannot make: every move in the middle of a drag
  // reported the left button as held. A sequence that releases — or never
  // sets — this is press, move, press again, and no UI drags on it.
  expect(between.every((event) => event.buttons === 1)).toBe(true);

  expect(events[down]).toMatchObject({ target: "canvas", x: from.x, y: from.y, button: 0 });
  expect(events[up]).toMatchObject({ target: "canvas", x: to.x, y: to.y, buttons: 0 });

  // And the canvas drew one stroke, because it was dragged across rather
  // than told to draw.
  const drawn = await strokes(page);
  expect(drawn).toHaveLength(1);
  expect(drawn[0]?.length).toBeGreaterThan(10);
  expect(drawn[0]?.[0]).toEqual({ x: from.x - Math.round(box.x), y: from.y - Math.round(box.y) });
  expect(drawn[0]?.[drawn[0].length - 1]).toEqual({
    x: to.x - Math.round(box.x),
    y: to.y - Math.round(box.y),
  });
});

test("a drag through a waypoint really passes through it", async ({ page }) => {
  const probe = probeFor(page);
  const box = await page.locator("#canvas").boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  const corner = { x: Math.round(box.x + 20), y: Math.round(box.y + 220) };
  await probe.moveTo({ x: Math.round(box.x + 20), y: Math.round(box.y + 20) });
  await clearEvents(page);
  await probe.drag(
    { x: Math.round(box.x + 20), y: Math.round(box.y + 20) },
    { x: Math.round(box.x + 320), y: Math.round(box.y + 220) },
    { via: [corner] },
  );

  const drawn = await strokes(page);
  expect(drawn).toHaveLength(1);
  const stroke = drawn[0] ?? [];
  const viaInCanvas = { x: corner.x - Math.round(box.x), y: corner.y - Math.round(box.y) };
  // An L, not a diagonal: the stroke contains the corner it was told to
  // round. A straight interpolation from start to end never would.
  expect(stroke).toContainEqual(viaInCanvas);
});

test("a middle-button drag reports the middle button, held", async ({ page }) => {
  const probe = probeFor(page);
  const box = await page.locator("#canvas").boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  await probe.moveTo({ x: Math.round(box.x + 20), y: Math.round(box.y + 20) });
  await clearEvents(page);
  await probe.drag(
    { x: Math.round(box.x + 20), y: Math.round(box.y + 20) },
    { x: Math.round(box.x + 220), y: Math.round(box.y + 120) },
    { button: "middle" },
  );

  const events = await loggedEvents(page);
  const [down] = events.filter((event) => event.type === "mousedown");
  // `button` 1 is middle; `buttons` 4 is the middle bit of the held mask.
  expect(down?.button).toBe(1);
  expect(down?.buttons).toBe(4);

  const types = events.map((event) => event.type);
  const held = events.slice(types.indexOf("mousedown") + 1, types.indexOf("mouseup"));
  expect(held.length).toBeGreaterThan(5);
  expect(held.every((event) => event.buttons === 4)).toBe(true);

  // The canvas only draws on the left button, so a middle drag draws nothing
  // — proof that `buttons` is carrying which button, not merely "a button".
  expect(await strokes(page)).toHaveLength(0);
});

test("doubleClick coalesces into one dblclick, with detail 2", async ({ page }) => {
  const probe = probeFor(page);
  await clearEvents(page);
  await probe.doubleClick(page.locator("#target-button"));

  const events = await loggedEvents(page);
  expect(sequence(events, "mousedown", "mouseup", "click", "dblclick")).toEqual([
    "mousedown",
    "mouseup",
    "click",
    "mousedown",
    "mouseup",
    "click",
    "dblclick",
  ]);

  const dbl = events.filter((event) => event.type === "dblclick");
  expect(dbl).toHaveLength(1);
  expect(dbl[0]?.target).toBe("target-button");
  // The browser's own click counter, which is what decides coalescing. The
  // fake records whatever `clickCount` the probe passed; only Chromium says
  // whether that produced a second click or restarted the count.
  expect(events.filter((event) => event.type === "click").map((event) => event.detail)).toEqual([
    1, 2,
  ]);
});

test("two separate clicks do not coalesce, so the test above means something", async ({ page }) => {
  const probe = probeFor(page);
  const button = page.locator("#target-button");
  await clearEvents(page);
  await probe.click(button);
  // Past any double-click interval.
  await page.waitForTimeout(600);
  await probe.click(button);

  const events = await loggedEvents(page);
  expect(events.filter((event) => event.type === "click")).toHaveLength(2);
  expect(events.filter((event) => event.type === "dblclick")).toHaveLength(0);
  expect(events.filter((event) => event.type === "click").map((event) => event.detail)).toEqual([
    1, 1,
  ]);
});

test("a right click arrives as contextmenu, button 2, and no click", async ({ page }) => {
  const probe = probeFor(page);
  await clearEvents(page);
  await probe.rightClick(page.locator("#canvas"));

  const events = await loggedEvents(page);
  expect(sequence(events, "mousedown", "contextmenu", "mouseup", "click")).toEqual([
    "mousedown",
    "contextmenu",
    "mouseup",
  ]);
  const [menu] = events.filter((event) => event.type === "contextmenu");
  expect(menu?.target).toBe("canvas");
  expect(menu?.button).toBe(2);
});

test("modifiers held for a click reach the mouse event, and are released after", async ({
  page,
}) => {
  const probe = probeFor(page);
  await clearEvents(page);
  await probe.click(page.locator("#target-button"), { modifiers: ["Shift", "Control"] });

  const events = await loggedEvents(page);
  const [click] = events.filter((event) => event.type === "click");
  // The fake records that `keyboard.down("Shift")` happened. Only a browser
  // puts `shiftKey` on the click that follows, which is what application
  // code actually reads.
  expect(click).toMatchObject({ shiftKey: true, ctrlKey: true, altKey: false, metaKey: false });

  // Released in reverse order, and nothing is left held.
  expect(
    events.filter((event) => event.type === "keyup").map((event) => event.key),
  ).toEqual(["Control", "Shift"]);

  await clearEvents(page);
  await probe.click(page.locator("#target-button"));
  const plain = (await loggedEvents(page)).filter((event) => event.type === "click");
  expect(plain[0]).toMatchObject({ shiftKey: false, ctrlKey: false });
});

test("an anchored target with an offset lands where the arithmetic says", async ({ page }) => {
  const probe = probeFor(page);
  const canvas = page.locator("#canvas");
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  await clearEvents(page);
  await probe.click({ element: canvas, anchor: "topLeft", offset: { x: 7, y: 9 }, as: "canvas" });

  const [down] = (await loggedEvents(page)).filter((event) => event.type === "mousedown");
  const expected = anchorPoint(box, "topLeft");
  // `anchorPoint` is unit-tested against a made-up box. This checks the same
  // arithmetic against the box Chromium reports for a laid-out element, and
  // that the resulting coordinate hits that element rather than its
  // neighbour.
  expect(down?.target).toBe("canvas");
  expect(down?.x).toBe(Math.round(expected.x + 7));
  expect(down?.y).toBe(Math.round(expected.y + 9));
});

test("a wheel over a target arrives as a real wheel event, with both deltas", async ({ page }) => {
  const probe = probeFor(page);
  await clearEvents(page);
  await probe.wheel(page.locator("#canvas"), 120, -30);

  const wheels = (await loggedEvents(page)).filter((event) => event.type === "wheel");
  expect(wheels).toHaveLength(1);
  expect(wheels[0]).toMatchObject({ target: "canvas", deltaX: -30, deltaY: 120 });
});

test("aiming at an element with no bounding box fails before any event", async ({ page }) => {
  const probe = probeFor(page);
  await clearEvents(page);

  // `display: none` in the fixture, so this is Chromium returning null from
  // `boundingBox()` rather than the fake being told to.
  await expect(probe.click(page.locator("#hidden-box"))).rejects.toThrow(/no bounding box/);
  expect(await loggedEvents(page)).toEqual([]);
});

/**
 * The rest of this file is about aiming at something that cannot be hit.
 *
 * It lives in the browser half because the fake cannot reach it: a fake is
 * told what box to report, so a test against it proves only that the
 * library believes its own arithmetic. The reason a 0 x 0 element was
 * clicked through for as long as it was is that only Chromium will say that
 * it hands out a box for one — and that the click then lands on the parent.
 */

test("a zero-size target is refused, and the page receives nothing", async ({ page }) => {
  const probe = probeFor(page);
  const zero = page.locator("#zero-box");

  // First: the premise. Chromium reports a real box for a 0 x 0 element, so
  // a null-box check cannot see this and the refusal has to be ours. If this
  // assertion ever fails the test below is passing for the wrong reason.
  const box = await zero.boundingBox();
  expect(box).not.toBeNull();
  expect(box).toMatchObject({ width: 0, height: 0 });

  await clearEvents(page);
  await expect(probe.click(zero)).rejects.toThrow(/zero size \(0 x 0\)/);

  // The assertion this issue exists for. Before the fix, this click landed
  // on `#row` and `probe.click` returned normally: the probe reported
  // success for hitting a different element.
  expect(await loggedEvents(page)).toEqual([]);

  // Not one mousemove either: the refusal happens while resolving, before
  // the pointer travels.
  await clearEvents(page);
  const refusedMove = await probe.moveTo(zero).catch((error: unknown) => error);
  expect(refusedMove).toBeInstanceOf(TargetHasNoAreaError);
  expect((refusedMove as Error).message).toMatch(/zero size/);
  expect(await loggedEvents(page)).toEqual([]);
  // Recorded, and carrying its trace, like a refused click (#22).
  expect(isTracedError(refusedMove) && refusedMove.probeAction.action.kind).toBe("move");
  expect(probe.trace.format()).toMatch(/move to .* <-- FAILED$/);

  // And this is what it was refusing to do, done by hand: aim at the centre
  // of the box Chromium reported, and click there. The event arrives on
  // `#column`, the parent — a different element from the one asked for, with
  // nothing in the result to say so. Kept as an assertion rather than a
  // comment because it is the whole justification for the refusal, and if a
  // browser ever starts delivering this click to the element itself, this
  // line is where that shows up.
  const aim = anchorPoint(box!, "center");
  await clearEvents(page);
  await page.mouse.move(aim.x, aim.y);
  await page.mouse.down();
  await page.mouse.up();
  const [strayClick] = (await loggedEvents(page)).filter((event) => event.type === "click");
  expect(strayClick?.target).toBe("column");
});

test("a zero-size box and a missing box are different errors, through an action", async ({
  page,
}) => {
  const probe = probeFor(page);
  // Through `probe.click`, which is how a caller meets these errors. This
  // test called `resolveTarget` directly until #17, because an action
  // re-threw every failure as a plain `Error` and the types were unreachable
  // from the public API — a test working around the library rather than
  // testing it.
  const noArea = await probe.click(page.locator("#zero-box")).catch((error: unknown) => error);
  const noBox = await probe.click(page.locator("#hidden-box")).catch((error: unknown) => error);

  // Different names and different messages, because they want different
  // fixes: one is "it is not rendered", the other is "it is rendered, with
  // no area". Both are an unaimable target, so both answer to
  // `TargetNotVisibleError` for a caller who only wants to know that aiming
  // failed.
  expect(noArea).toBeInstanceOf(TargetHasNoAreaError);
  expect(noArea).toBeInstanceOf(TargetNotVisibleError);
  expect(noBox).toBeInstanceOf(TargetNotVisibleError);
  expect(noBox).not.toBeInstanceOf(TargetHasNoAreaError);
  expect((noArea as Error).message).toMatch(/zero size/);
  expect((noBox as Error).message).toMatch(/no bounding box/);
  // And the message no longer offers a cause it never checked.
  expect((noBox as Error).message).not.toMatch(/zero size/);

  // The subclass's own data survives the action too — the box Chromium
  // reported, not a number this suite made up.
  expect((noArea as TargetHasNoAreaError).box).toMatchObject({ width: 0, height: 0 });

  // And the type costs nothing: the history the wrapper existed to attach is
  // still on the message, and now also reachable as a field.
  expect((noArea as Error).message).toMatch(/what the probe did/);
  expect(isTracedError(noArea) && noArea.probeAction.action.kind).toBe("click");
});

test("zero in one dimension, or by transform, is refused the same way", async ({ page }) => {
  const probe = probeFor(page);

  // A box with a side is still a box with no area. A browser lays all three
  // of these out and reports them; none of them can receive a click.
  const cases = [
    { id: "#thin-box", box: { width: 0, height: 50 } },
    { id: "#flat-box", box: { width: 50, height: 0 } },
    // Laid out at 40 x 40 and scaled away: nothing special to detect, the
    // reported box is already 0 x 0.
    { id: "#scaled-box", box: { width: 0, height: 0 } },
  ];

  for (const { id, box } of cases) {
    const locator = page.locator(id);
    expect(await locator.boundingBox(), id).toMatchObject(box);

    await clearEvents(page);
    await expect(probe.click(locator), id).rejects.toThrow(/zero size/);
    expect(await loggedEvents(page), id).toEqual([]);
  }
});

test("a sub-pixel target is not refused, and the click lands on it", async ({ page }) => {
  const probe = probeFor(page);
  const sliver = page.locator("#sliver-box");

  // 0.4px in the stylesheet, snapped by the device pixel ratio to something
  // under 1 — the case a size threshold any larger than zero would wrongly
  // refuse.
  const box = await sliver.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width).toBeGreaterThan(0);
  expect(box?.width).toBeLessThan(1);

  await clearEvents(page);
  await probe.click(sliver);

  // This is why the rule is "zero", not "small": the fractional coordinate
  // at the centre of a sub-pixel box is inside it, and Chromium delivers the
  // click to it. Refusing this would refuse an action that works.
  const [click] = (await loggedEvents(page)).filter((event) => event.type === "click");
  expect(click?.target).toBe("sliver-box");
});

/**
 * The last two are about what the page believes is *held* after a drag that
 * failed on its way (#18).
 *
 * The fake can say `mouse.up()` was called, and that is how this defect
 * survived: the calls looked right. What it cannot say is what the browser
 * thinks is pressed afterwards, and that is the whole cost of the bug — not
 * the drag that failed, but the next `moveTo` arriving as a drag and the
 * next `click` as a release-then-click, with the failure reported against a
 * later action that had nothing wrong with it.
 */

test("a drag that fails after the press releases the button, and the page sees it", async ({
  page,
}) => {
  const probe = probeFor(page);
  const box = await page.locator("#canvas").boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  const start = { x: Math.round(box.x + 30), y: Math.round(box.y + 30) };
  await probe.moveTo(start);
  await clearEvents(page);

  // `#hidden-box` is `display: none`, so Chromium reports no box for it and
  // the drag fails while resolving its destination — which happens after the
  // press, deliberately, because a drag's destination often depends on what
  // the drag moved.
  const failure = await probe
    .drag(start, page.locator("#hidden-box"))
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(TargetNotVisibleError);
  expect(isTracedError(failure) && failure.probeAction.action.kind).toBe("drag");

  // First, the event the page never received before this fix.
  const events = await loggedEvents(page);
  const ups = events.filter((event) => event.type === "mouseup");
  expect(ups).toHaveLength(1);
  expect(ups[0]).toMatchObject({ target: "canvas", button: 0, buttons: 0 });
  expect(sequence(events, "mousedown", "mouseup")).toEqual(["mousedown", "mouseup"]);

  // Then the thing that actually matters: the next journey is a journey, not
  // a drag. Every move reports no button held; with the press still owed
  // they all report `buttons === 1`.
  await probe.moveTo({
    x: Math.round(box.x + box.width - 30),
    y: Math.round(box.y + box.height - 30),
  });
  const afterwards = (await loggedEvents(page)).slice(events.length);
  const moves = afterwards.filter((event) => event.type === "mousemove");
  expect(moves.length).toBeGreaterThan(5);
  expect(moves.every((event) => event.buttons === 0)).toBe(true);

  // The canvas is the independent witness. It extends a stroke only while
  // the button reports held, so the stroke the failed press opened still has
  // the single point that press gave it, and the journey above added none.
  const drawn = await strokes(page);
  expect(drawn).toHaveLength(1);
  expect(drawn[0]).toHaveLength(1);

  // And the ordinary click a suite does next is an ordinary click: one
  // `click` with `detail: 1`, nothing left over.
  await clearEvents(page);
  await probe.click(page.locator("#target-button"));
  const clicks = (await loggedEvents(page)).filter((event) => event.type === "click");
  expect(clicks).toHaveLength(1);
  expect(clicks[0]).toMatchObject({ target: "target-button", detail: 1, buttons: 0 });
});

test("a waypoint that cannot be aimed at releases the button as well", async ({ page }) => {
  const probe = probeFor(page);
  const box = await page.locator("#canvas").boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;

  const start = { x: Math.round(box.x + 30), y: Math.round(box.y + 200) };
  await probe.moveTo(start);
  await clearEvents(page);

  // The second waypoint of two, so the failure happens partway through the
  // list rather than at the destination — a different exit from the same
  // held button. `#zero-box` is the refusal #20 added, which is how this
  // became reachable without a `display: none` anywhere.
  const failure = await probe
    .drag(start, { x: Math.round(box.x + 300), y: Math.round(box.y + 200) }, {
      via: [{ x: Math.round(box.x + 100), y: Math.round(box.y + 60) }, page.locator("#zero-box")],
    })
    .catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TargetHasNoAreaError);
  expect((failure as TargetHasNoAreaError).box).toMatchObject({ width: 0, height: 0 });
  expect(isTracedError(failure) && failure.probeAction.action.kind).toBe("drag");

  const events = await loggedEvents(page);
  expect(sequence(events, "mousedown", "mouseup")).toEqual(["mousedown", "mouseup"]);
  expect(events.filter((event) => event.type === "mouseup")[0]).toMatchObject({ buttons: 0 });

  await probe.moveTo({ x: Math.round(box.x + 300), y: Math.round(box.y + 60) });
  const moves = (await loggedEvents(page))
    .slice(events.length)
    .filter((event) => event.type === "mousemove");
  expect(moves.length).toBeGreaterThan(5);
  expect(moves.every((event) => event.buttons === 0)).toBe(true);
});
