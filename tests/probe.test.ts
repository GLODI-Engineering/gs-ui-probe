import { describe, expect, it } from "vitest";

import {
  TargetHasNoAreaError,
  TargetNotVisibleError,
  anchorPoint,
  isAimableBox,
  resolveTarget,
} from "../src/geometry.js";
import { Probe } from "../src/probe.js";
import type { PageLike } from "../src/probe.js";
import { isTracedError } from "../src/trace.js";
import { FakePage, fakeElement, missingElement } from "./fake-page.js";

function probeOn(page: FakePage, options = {}) {
  return new Probe(page, { settleMs: 0, ...options });
}

const button = fakeElement({ x: 100, y: 100, width: 80, height: 40 });

describe("aiming", () => {
  it("aims at an element's centre by default", async () => {
    const page = new FakePage();
    await probeOn(page).click(button);
    expect(page.moves().at(-1)).toEqual({ x: 140, y: 120 });
  });

  it("aims at an anchor when asked", async () => {
    const page = new FakePage();
    await probeOn(page).click({ element: button, anchor: "topLeft" });
    expect(page.moves().at(-1)).toEqual({ x: 100, y: 100 });
  });

  it("applies an offset after the anchor", async () => {
    const page = new FakePage();
    // `right` is the last pixel inside, x + width - 1 = 179 (#31).
    await probeOn(page).click({ element: button, anchor: "right", offset: { x: 10 } });
    expect(page.moves().at(-1)).toEqual({ x: 189, y: 120 });
  });

  it("aims every far-edge anchor at the last pixel inside the box (#31)", () => {
    const box = { x: 100, y: 100, width: 80, height: 40 };
    expect(anchorPoint(box, "right")).toEqual({ x: 179, y: 120 });
    expect(anchorPoint(box, "bottom")).toEqual({ x: 140, y: 139 });
    expect(anchorPoint(box, "topRight")).toEqual({ x: 179, y: 100 });
    expect(anchorPoint(box, "bottomLeft")).toEqual({ x: 100, y: 139 });
    expect(anchorPoint(box, "bottomRight")).toEqual({ x: 179, y: 139 });
    // The near edges are the box's start, unchanged.
    expect(anchorPoint(box, "top")).toEqual({ x: 140, y: 100 });
    expect(anchorPoint(box, "left")).toEqual({ x: 100, y: 120 });
    expect(anchorPoint(box, "topLeft")).toEqual({ x: 100, y: 100 });
  });

  it("clamps a far edge onto the start of a box under two pixels across", () => {
    // x + width - 1 would fall before the box: a 1 px box's far edge is its
    // start, and so is a sub-pixel one's.
    expect(anchorPoint({ x: 10, y: 20, width: 1, height: 1 }, "bottomRight")).toEqual({
      x: 10,
      y: 20,
    });
    expect(anchorPoint({ x: 10.5, y: 20.25, width: 0.4, height: 0.5 }, "bottomRight")).toEqual({
      x: 10.5,
      y: 20.25,
    });
    expect(anchorPoint({ x: 10, y: 20, width: 1.5, height: 30 }, "right")).toEqual({
      x: 10.5,
      y: 35,
    });
  });

  it("takes a bare point, for things that are not elements", async () => {
    // On a canvas the interesting positions are computed, not rendered.
    const page = new FakePage();
    await probeOn(page).click({ x: 42, y: 99 });
    expect(page.moves().at(-1)).toEqual({ x: 42, y: 99 });
  });

  it("takes a function, resolved when the action runs", async () => {
    // A drag's destination often depends on what the drag itself moved, so
    // resolving every target up front would be wrong.
    const page = new FakePage();
    let where = { x: 10, y: 10 };
    const probe = probeOn(page);
    await probe.click(() => where);
    where = { x: 300, y: 300 };
    await probe.click(() => where);
    expect(page.moves().at(-1)).toEqual({ x: 300, y: 300 });
  });

  it("says plainly when a target is not on screen", async () => {
    const page = new FakePage();
    await expect(probeOn(page).click(missingElement())).rejects.toThrow(/no bounding box/);
    await expect(probeOn(page).click(missingElement())).rejects.toThrow(
      expect.objectContaining({ message: expect.stringContaining("not visible") }),
    );
  });
});

/**
 * A box with no area, which a browser hands out for `width: 0`, for
 * `height: 0`, and for an element scaled away by a transform.
 *
 * The browser suite owns the part that matters — that such a click used to
 * land on the parent and report success, and now does not happen at all.
 * These are the edges of the rule, where a fake is the better instrument
 * because it can report a box no stylesheet would produce.
 */
describe("a target with no area", () => {
  it("refuses a zero-size box instead of aiming at it", async () => {
    const page = new FakePage();
    await expect(
      probeOn(page).click(fakeElement({ x: 100, y: 100, width: 0, height: 0 })),
    ).rejects.toThrow(/zero size \(0 x 0\)/);
    // Nothing was dispatched: not a move, not a press, not even a settle.
    expect(page.events).toEqual([]);
  });

  it("refuses a box that is zero in one dimension only", async () => {
    const page = new FakePage();
    // A line has no area to hit, however long it is.
    await expect(
      probeOn(page).click(fakeElement({ x: 10, y: 10, width: 0, height: 50 })),
    ).rejects.toThrow(/zero size \(0 x 50\)/);
    await expect(
      probeOn(page).click(fakeElement({ x: 10, y: 10, width: 50, height: 0 })),
    ).rejects.toThrow(/zero size \(50 x 0\)/);
    expect(page.events).toEqual([]);
  });

  it("refuses it through an anchor and an offset too", async () => {
    const page = new FakePage();
    // Deliberate: an offset does not excuse the target, or the same element
    // would throw or not depending on a number added afterwards. A caller
    // who means "20 px right of this marker" says so with a function target.
    await expect(
      probeOn(page).click({
        element: fakeElement({ x: 10, y: 10, width: 0, height: 0 }),
        anchor: "topLeft",
        offset: { x: 20 },
        as: "marker",
      }),
    ).rejects.toThrow(/Cannot aim at marker: it has zero size/);
    expect(page.events).toEqual([]);
  });

  it("still aims at a sub-pixel box, which is not zero size", async () => {
    const page = new FakePage();
    // The browser suite proves a click here reaches the element. Refusing
    // anything merely small would refuse an action that works.
    await probeOn(page).click(fakeElement({ x: 10, y: 20, width: 0.4, height: 0.4 }));
    expect(page.moves().at(-1)).toEqual({ x: 10.2, y: 20.2 });
  });

  it("refuses a box that is negative or not finite", async () => {
    const page = new FakePage();
    // No browser reports these; a hand-written `HasBoundingBox` can, and
    // the midpoint of such a box is a coordinate nobody should be clicking.
    await expect(
      probeOn(page).click(fakeElement({ x: 0, y: 0, width: -10, height: 10 })),
    ).rejects.toThrow(/negative side/);
    await expect(
      probeOn(page).click(fakeElement({ x: 0, y: 0, width: Number.NaN, height: 10 })),
    ).rejects.toThrow(/not a finite rectangle/);
    await expect(
      probeOn(page).click(fakeElement({ x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 })),
    ).rejects.toThrow(/not a finite rectangle/);
    expect(page.events).toEqual([]);
  });

  it("answers the same question without throwing, via isAimableBox", async () => {
    // So a caller whose target may legitimately have no area can ask first
    // rather than catch.
    expect(isAimableBox({ x: 0, y: 0, width: 1, height: 1 })).toBe(true);
    expect(isAimableBox({ x: 0, y: 0, width: 0.4, height: 20 })).toBe(true);
    expect(isAimableBox({ x: 0, y: 0, width: 0, height: 20 })).toBe(false);
    expect(isAimableBox({ x: 0, y: 0, width: 20, height: 0 })).toBe(false);
    expect(isAimableBox({ x: 0, y: 0, width: -1, height: 20 })).toBe(false);
    expect(isAimableBox({ x: 0, y: 0, width: Number.NaN, height: 20 })).toBe(false);
  });

  it("is a different error from a target with no box at all", async () => {
    const noArea = await resolveTarget(fakeElement({ x: 0, y: 0, width: 0, height: 9 })).catch(
      (error: unknown) => error,
    );
    const noBox = await resolveTarget(missingElement()).catch((error: unknown) => error);

    // Different faults, different fixes, so different names — and both are
    // an unaimable target, so both answer to `TargetNotVisibleError`.
    expect(noArea).toBeInstanceOf(TargetHasNoAreaError);
    expect(noArea).toBeInstanceOf(TargetNotVisibleError);
    expect((noArea as TargetHasNoAreaError).name).toBe("TargetHasNoAreaError");
    expect((noArea as TargetHasNoAreaError).box).toEqual({ x: 0, y: 0, width: 0, height: 9 });
    expect(noBox).not.toBeInstanceOf(TargetHasNoAreaError);
    expect((noBox as Error).name).toBe("TargetNotVisibleError");
  });
});

describe("clicking", () => {
  it("presses and releases, having travelled there first", async () => {
    const page = new FakePage();
    await probeOn(page).click(button);
    expect(page.kinds().slice(-2)).toEqual(["down", "up"]);
    expect(page.moves().length).toBeGreaterThan(1);
  });

  it("sends a real double-click, not two clicks", async () => {
    // A UI listening for `dblclick` never hears two independent clicks.
    const page = new FakePage();
    await probeOn(page).doubleClick(button);
    const counts = page.events
      .filter((e) => e.type === "down")
      .map((e) => (e as { clickCount: number }).clickCount);
    expect(counts).toEqual([1, 2]);
  });

  it("right-clicks with the right button", async () => {
    const page = new FakePage();
    await probeOn(page).rightClick(button);
    expect(page.events.find((e) => e.type === "down")).toMatchObject({ button: "right" });
  });

  it("holds modifiers around the press and releases them after", async () => {
    const page = new FakePage();
    await probeOn(page).click(button, { modifiers: ["Shift", "Control"] });
    expect(page.kinds()).toEqual([
      ...Array(page.moves().length).fill("move"),
      "keydown",
      "keydown",
      "down",
      "up",
      "keyup",
      "keyup",
    ]);
  });

  it("releases modifiers even when the action throws", async () => {
    // Otherwise one failure leaves Shift held and every later test in the
    // file does something subtly different.
    const page = new FakePage();
    const probe = probeOn(page);
    await expect(
      probe.withModifiers(["Shift"], async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(page.kinds()).toEqual(["keydown", "keyup"]);
  });
});

/**
 * What happens when a release is the thing that fails (#24).
 *
 * The `finally` that used to do the releasing had two faults at once: one
 * failing `keyboard.up` abandoned every modifier after it, and — because a
 * throwing `finally` discards the exception in flight — that same failure
 * replaced the reason the action failed. A modifier left held is worse than
 * the action that failed: every later step of a scenario arrives shifted,
 * and nothing in the trace says why.
 *
 * This suite owns "was every release attempted" and "which error came out".
 * `tests/browser/keyboard.browser.ts` owns the half it cannot reach: what
 * the page itself believes is still held afterwards.
 */
describe("holding modifiers when a release fails", () => {
  /**
   * The real page's `keyboard.up` with a failure injected. It records the
   * attempt and *then* throws, because "did the probe try to release this
   * one" is exactly what these tests ask.
   */
  const wedged = (page: FakePage, failing: (key: string) => string | undefined): PageLike => ({
    mouse: page.mouse,
    keyboard: {
      ...page.keyboard,
      up: async (key: string) => {
        await page.keyboard.up(key);
        const message = failing(key);
        if (message !== undefined) throw new Error(message);
      },
    },
    waitForTimeout: (ms: number) => page.waitForTimeout(ms),
  });

  const releases = (page: FakePage) =>
    page.events.filter((e) => e.type === "keyup").map((e) => (e as { key: string }).key);

  it("attempts every release even when an earlier one throws", async () => {
    const page = new FakePage();
    // Released in reverse, so `Control` fails first — and `Shift`, the one
    // the old loop walked away from, is the whole point of the test.
    const probe = new Probe(
      wedged(page, (key) => (key === "Control" ? "Target page closed" : undefined)),
      { settleMs: 0 },
    );
    await expect(probe.withModifiers(["Shift", "Control"], async () => {})).rejects.toThrow(
      "Target page closed",
    );
    expect(releases(page)).toEqual(["Control", "Shift"]);
  });

  it("reports a release failure when nothing else went wrong", async () => {
    // The success path keeps it: cleanup that genuinely could not happen is
    // news when there is no other news, and swallowing it everywhere would
    // hide a page that has gone away.
    const page = new FakePage();
    const probe = new Probe(wedged(page, () => "Target page closed"), { settleMs: 0 });
    await expect(probe.click(button, { modifiers: ["Shift"] })).rejects.toThrow(
      "Target page closed",
    );
  });

  it("reports the first failure in release order when several fail", async () => {
    const page = new FakePage();
    const probe = new Probe(wedged(page, (key) => `${key} is wedged`), { settleMs: 0 });
    // One caller, one error: the first refusal in release order travels, the
    // rest are attempted and their failures dropped. They are near-always
    // the same cause — a page that closed or navigated — and the earliest
    // one is the closest witness to it.
    await expect(
      probe.withModifiers(["Shift", "Alt", "Control"], async () => {}),
    ).rejects.toThrow("Control is wedged");
    expect(releases(page)).toEqual(["Control", "Alt", "Shift"]);
  });

  it("lets the body's failure through, with its class and its annotation", async () => {
    const page = new FakePage();
    const probe = new Probe(wedged(page, () => "Target page closed"), { settleMs: 0 });
    const failure = await probe
      .drag({ x: 0, y: 0 }, missingElement(), { modifiers: ["Shift", "Control"] })
      .catch((error: unknown) => error);

    // The reason the drag failed is the news. The release that could not
    // happen is the smaller half of the story and must not overwrite the
    // class, the message or the `probeAction` #21 attaches.
    expect(failure).toBeInstanceOf(TargetNotVisibleError);
    expect((failure as Error).message).toMatch(/no bounding box/);
    expect(isTracedError(failure) && failure.probeAction.action.kind).toBe("drag");
    // And the modifiers were still both attempted on the way out.
    expect(releases(page)).toEqual(["Control", "Shift"]);
  });

  it("releases what was pressed when a press fails, and nothing else", async () => {
    const page = new FakePage();
    const refusing: PageLike = {
      mouse: page.mouse,
      keyboard: {
        ...page.keyboard,
        down: async (key: string) => {
          if (key === "Control") throw new Error("Target page closed");
          await page.keyboard.down(key);
        },
      },
      waitForTimeout: (ms: number) => page.waitForTimeout(ms),
    };
    let bodyRan = false;
    await expect(
      new Probe(refusing, { settleMs: 0 }).withModifiers(["Shift", "Control"], async () => {
        bodyRan = true;
      }),
    ).rejects.toThrow("Target page closed");

    expect(bodyRan).toBe(false);
    // `Shift` reached the page, so `Shift` is released. `Control` never did,
    // and a `keyup` for a `keydown` the page never saw is an event of our
    // own invention — the same reason #18 keeps its press outside the `try`.
    expect(page.kinds()).toEqual(["keydown", "keyup"]);
    expect(releases(page)).toEqual(["Shift"]);
  });
});

describe("dragging", () => {
  it("presses, travels, and releases — in that order", async () => {
    const page = new FakePage();
    await probeOn(page).drag({ x: 0, y: 0 }, { x: 200, y: 0 });
    const kinds = page.kinds();
    const down = kinds.indexOf("down");
    const up = kinds.indexOf("up");
    expect(down).toBeGreaterThanOrEqual(0);
    expect(up).toBeGreaterThan(down);
    // The journey is the point: a drag implemented as press-jump-release
    // exercises none of the dragging.
    expect(kinds.slice(down, up).filter((k) => k === "move").length).toBeGreaterThan(3);
  });

  it("passes through waypoints", async () => {
    const page = new FakePage();
    await probeOn(page).drag({ x: 0, y: 0 }, { x: 200, y: 0 }, { via: [{ x: 100, y: 100 }] });
    expect(page.moves().some((m) => Math.hypot(m.x - 100, m.y - 100) < 1e-6)).toBe(true);
  });

  it("holds after pressing, so a drag that needs a beat to start can start", async () => {
    const page = new FakePage();
    await new Probe(page, { settleMs: 0 }).drag({ x: 0, y: 0 }, { x: 50, y: 0 }, { holdMs: 75 });
    const downIndex = page.events.findIndex((e) => e.type === "down");
    expect(page.events[downIndex + 1]).toEqual({ type: "wait", ms: 75 });
  });

  it("dragBy moves relative to where it started", async () => {
    const page = new FakePage();
    await probeOn(page).dragBy(button, 60, -20);
    expect(page.moves().at(-1)).toEqual({ x: 200, y: 100 });
  });

  /**
   * A press that is never released costs nothing to the drag that failed and
   * everything to the actions after it (#18). The fake can only show that
   * `up` was called; `tests/browser/pointer.browser.ts` is where the page's
   * own opinion of what is held is asserted.
   */
  describe("a failure after the press", () => {
    const pressAndRelease = (page: FakePage) =>
      page.kinds().filter((kind) => kind === "down" || kind === "up");

    it("releases when the destination cannot be resolved", async () => {
      const page = new FakePage();
      await expect(probeOn(page).drag({ x: 0, y: 0 }, missingElement())).rejects.toThrow(
        /no bounding box/,
      );
      expect(pressAndRelease(page)).toEqual(["down", "up"]);
      expect(page.kinds().at(-1)).toBe("up");
    });

    it("releases when a waypoint fails partway through the list", async () => {
      // The second of three: the loop is interrupted with the button down
      // and nothing travelled yet.
      const page = new FakePage();
      await expect(
        probeOn(page).drag(
          { x: 0, y: 0 },
          { x: 200, y: 0 },
          { via: [{ x: 50, y: 50 }, missingElement(), { x: 150, y: 50 }] },
        ),
      ).rejects.toThrow(/no bounding box/);
      expect(pressAndRelease(page)).toEqual(["down", "up"]);
    });

    it("releases when a lazy destination throws on its own account", async () => {
      const page = new FakePage();
      await expect(
        probeOn(page).drag({ x: 0, y: 0 }, () => {
          throw new Error("the node moved");
        }),
      ).rejects.toThrow("the node moved");
      expect(pressAndRelease(page)).toEqual(["down", "up"]);
    });

    it("releases when the journey itself fails", async () => {
      // A page that goes away mid-drag: `mouse.move` rejects after the
      // press, which no amount of early target resolution would catch.
      const page = new FakePage();
      let moves = 0;
      const flaky: PageLike = {
        mouse: {
          ...page.mouse,
          move: async (x: number, y: number) => {
            if (++moves > 3) throw new Error("Target page closed");
            await page.mouse.move(x, y);
          },
        },
        keyboard: page.keyboard,
        waitForTimeout: (ms: number) => page.waitForTimeout(ms),
      };
      await expect(
        new Probe(flaky, { settleMs: 0 }).drag({ x: 0, y: 0 }, { x: 400, y: 0 }),
      ).rejects.toThrow("Target page closed");
      expect(pressAndRelease(page)).toEqual(["down", "up"]);
    });

    it("keeps the error's class and its trace annotation", async () => {
      // The release is cleanup; what the caller catches must still be the
      // typed refusal #21 made survive an action.
      const page = new FakePage();
      const probe = probeOn(page);
      const failure = await probe
        .drag({ x: 0, y: 0 }, fakeElement({ x: 10, y: 10, width: 0, height: 20 }))
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(TargetHasNoAreaError);
      expect((failure as Error).message).toMatch(/zero size/);
      expect(isTracedError(failure) && failure.probeAction.action.kind).toBe("drag");
      expect(pressAndRelease(page)).toEqual(["down", "up"]);
    });

    it("lets the original failure through even when the release also fails", async () => {
      const page = new FakePage();
      const wedged: PageLike = {
        mouse: {
          ...page.mouse,
          up: async () => {
            throw new Error("Target page closed");
          },
        },
        keyboard: page.keyboard,
        waitForTimeout: (ms: number) => page.waitForTimeout(ms),
      };
      // The reason the drag failed is the news; a release that cannot happen
      // is the smaller half of the story and must not overwrite it.
      await expect(
        new Probe(wedged, { settleMs: 0 }).drag({ x: 0, y: 0 }, missingElement()),
      ).rejects.toThrow(/no bounding box/);
    });

    it("sends no stray release when the press itself fails", async () => {
      // A `mouseup` the page has no `mousedown` for is an event of our
      // invention, and some UI starts a gesture on it.
      const page = new FakePage();
      const refusing: PageLike = {
        mouse: {
          ...page.mouse,
          down: async () => {
            throw new Error("Target page closed");
          },
        },
        keyboard: page.keyboard,
        waitForTimeout: (ms: number) => page.waitForTimeout(ms),
      };
      await expect(
        new Probe(refusing, { settleMs: 0 }).drag({ x: 0, y: 0 }, { x: 100, y: 0 }),
      ).rejects.toThrow("Target page closed");
      expect(pressAndRelease(page)).toEqual([]);
    });
  });
});

describe("keyboard", () => {
  it("presses a sequence in order", async () => {
    const page = new FakePage();
    await probeOn(page).press(["Escape", "Control+z"]);
    expect(page.events.filter((e) => e.type === "keypress")).toEqual([
      { type: "keypress", key: "Escape" },
      { type: "keypress", key: "Control+z" },
    ]);
  });

  /**
   * #15. Playwright takes a chord's last segment verbatim, so `"Control+Z"`
   * presses the character `Z` with Shift up — a pair no keyboard sends. The
   * probe hands Playwright what a person's fingers would: the letter
   * lower-case unless Shift is part of the chord. The browser suite checks
   * what arrives; this checks the string that leaves.
   */
  it.each([
    ["Control+Z", "Control+z"],
    ["Control+z", "Control+z"],
    ["Control+s", "Control+s"],
    ["Meta+Alt+K", "Meta+Alt+k"],
    ["Control+Shift+Z", "Control+Shift+Z"],
    ["Shift+Z", "Shift+Z"],
    // #28: a lone capital is typed with Shift held; lower-case is not.
    ["Z", "Shift+Z"],
    ["A", "Shift+A"],
    ["z", "z"],
    // #40: a US-shifted symbol holds Shift, alone or in a chord.
    ["!", "Shift+!"],
    ["?", "Shift+?"],
    ["+", "Shift++"],
    ["Control+!", "Control+Shift+!"],
    ["Control++", "Control+Shift++"],
    ["Control+Shift+!", "Control+Shift+!"],
    // Unshifted on a US keyboard: forwarded untouched.
    ["=", "="],
    ["/", "/"],
    ["1", "1"],
    ["Escape", "Escape"],
    ["Enter", "Enter"],
    ["Control+Enter", "Control+Enter"],
    ["Control+F5", "Control+F5"],
  ])("sends %s as %s", async (written, sent) => {
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.press(written);
    expect(page.events.filter((e) => e.type === "keypress")).toEqual([
      { type: "keypress", key: sent },
    ]);
    // The trace says what the browser was asked to do, not what was written.
    expect(probe.trace.format()).toContain(`press ${sent}`);
  });

  it("types text", async () => {
    const page = new FakePage();
    await probeOn(page).type("100k");
    expect(page.events.find((e) => e.type === "text")).toEqual({ type: "text", text: "100k" });
  });

  it("types each shifted character with Shift held, and the runs between as text", async () => {
    // Capitals (#28) and the US-shifted symbols (#40).
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.type("Hello World! a=b");
    expect(page.events.filter((e) => e.type === "text" || e.type === "keypress")).toEqual([
      { type: "keypress", key: "Shift+H" },
      { type: "text", text: "ello " },
      { type: "keypress", key: "Shift+W" },
      { type: "text", text: "orld" },
      { type: "keypress", key: "Shift+!" },
      { type: "text", text: " a=b" },
    ]);
    // One action in the trace, as the caller wrote it.
    expect(probe.trace.actions.map((entry) => entry.action.kind)).toEqual(["type"]);
    expect(probe.trace.format()).toContain("Hello World! a=b");
  });
});

describe("jitter", () => {
  it("is off by default, so a test can be exact", async () => {
    const page = new FakePage();
    await probeOn(page).click(button);
    expect(page.moves().at(-1)).toEqual({ x: 140, y: 120 });
  });

  it("lands within the radius when enabled, and repeats for a seed", async () => {
    // Raise it to find hit targets smaller than they look; keep it under
    // the real tolerance or you are testing the jitter.
    const run = async () => {
      const page = new FakePage();
      await probeOn(page, { jitterPx: 5, seed: 17 }).click(button);
      return page.moves().at(-1) ?? { x: 0, y: 0 };
    };
    const first = await run();
    expect(Math.hypot(first.x - 140, first.y - 120)).toBeLessThanOrEqual(5 + 1e-9);
    expect(await run()).toEqual(first);
  });
});

describe("the trace", () => {
  it("records what was done, in order", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    probe.trace.note("setting up");
    await probe.click(button);
    await probe.drag({ x: 0, y: 0 }, { x: 10, y: 10 });
    await probe.press("Enter");
    expect(probe.trace.format()).toContain("setting up");
    expect(probe.trace.format()).toContain("click");
    expect(probe.trace.format()).toContain("drag");
    expect(probe.trace.format()).toContain("press Enter");
  });

  it("attaches the history to a failure, because the action that threw is rarely the wrong one", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.click(button);
    await expect(probe.click(missingElement())).rejects.toThrow(/what the probe did/);
  });

  it("keeps the error's type while it attaches the history", async () => {
    // The point of #17: the trace used to re-throw a plain `Error`, so the
    // distinction `TargetHasNoAreaError` exists to draw — "not rendered",
    // retry, versus "rendered with no area", never retry — was unreachable
    // from any action.
    const page = new FakePage();
    const probe = probeOn(page);
    const noArea = await probe
      .click(fakeElement({ x: 0, y: 0, width: 0, height: 9 }))
      .catch((error: unknown) => error);

    expect(noArea).toBeInstanceOf(TargetHasNoAreaError);
    expect(noArea).toBeInstanceOf(TargetNotVisibleError);
    // The subclass's own data survives too, not only its prototype.
    expect((noArea as TargetHasNoAreaError).box).toEqual({ x: 0, y: 0, width: 0, height: 9 });
    // And the history is still there, which is why the wrapper existed.
    expect((noArea as Error).message).toMatch(/what the probe did/);
    expect((noArea as Error).message).toMatch(/click .* failed: /);
    expect((noArea as Error).message).toMatch(/zero size/);
  });

  it("carries the action, the history and the original message on the error", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.press("Enter");
    const error = await probe.click(missingElement()).catch((e: unknown) => e);

    expect(isTracedError(error)).toBe(true);
    if (!isTracedError(error)) return;
    // Structured, so a reporter reads the action rather than parsing it back
    // out of the message.
    expect(error.probeAction.action).toMatchObject({ kind: "click" });
    expect(error.probeAction.trace).toContain("press Enter");
    // The original message, kept exactly — nothing the error said is lost by
    // annotating it.
    expect(error.probeAction.originalMessage).toMatch(/^Cannot aim at target: /);
    expect(error.probeAction.originalMessage).not.toContain("what the probe did");
    // The frozen history, not a live view: the probe kept going afterwards.
    const atFailure = error.probeAction.trace;
    await probe.press("Escape");
    expect(error.probeAction.trace).toBe(atFailure);
    expect(probe.trace.format()).toContain("press Escape");
  });

  it("annotates once, so an action nested in another does not stack prefixes", async () => {
    // A caller's own layer wraps these actions in `trace.record` to name the
    // step; two records in the stack must not mean two prefixes and two
    // copies of the history.
    const page = new FakePage();
    const probe = probeOn(page);
    const error = await probe.trace
      .record({ kind: "note", text: "wrapping step" }, () => probe.click(missingElement()))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TargetNotVisibleError);
    const message = (error as Error).message;
    expect(message.match(/what the probe did/g)).toHaveLength(1);
    expect(message.match(/ failed: /g)).toHaveLength(1);
    // The inner action is the specific one, so it is the one named.
    expect(isTracedError(error) && error.probeAction.action.kind).toBe("click");
    // And the outer line records the failure without the trace inside it.
    const outer = probe.trace.actions.at(-1)?.failed ?? "";
    expect(outer).toContain("it has no bounding box");
    expect(outer).not.toContain("what the probe did");
  });

  it("wraps a thrown non-error, pointing `cause` at it", async () => {
    // Nothing to keep the type of, so this is the old behaviour — plus the
    // thrown value reachable instead of stringified and dropped.
    const page = new FakePage();
    const probe = probeOn(page);
    const thrown = { code: 418 };
    const error = await probe.trace
      .record({ kind: "note", text: "throws an object" }, async () => {
        throw thrown;
      })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("what the probe did");
    expect((error as Error).cause).toBe(thrown);
  });

  /**
   * #22. `moveTo` and `dragBy` used to resolve their target before
   * `trace.record`, so a refusal there came out bare: no `probeAction`, no
   * history in the message, and no line in the trace at all.
   */
  it("records a refused moveTo as a failed line with no distance", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.press("Enter");
    const error = await probe
      .moveTo({ element: missingElement(), as: "the palette" })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TargetNotVisibleError);
    expect(isTracedError(error)).toBe(true);
    if (!isTracedError(error)) return;
    expect(error.probeAction.action).toEqual({ kind: "move", to: "the palette" });
    expect(error.probeAction.trace).toContain("press Enter");
    expect(error.message).toMatch(/^move to the palette failed: Cannot aim at the palette/);
    expect(probe.trace.format()).toMatch(/move to the palette <-- FAILED$/);
    expect(probe.trace.actions.at(-1)?.action).toEqual({ kind: "move", to: "the palette" });
    // Nothing reached the page.
    expect(page.moves()).toEqual([]);
  });

  it("keeps the distance on a move that succeeds", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.moveTo({ x: 30, y: 40 });
    expect(probe.trace.actions.at(-1)?.action).toEqual({ kind: "move", to: "(30, 40)", px: 50 });
    expect(probe.trace.format()).toContain("move to (30, 40) (50px)");
  });

  it("records a refused dragBy as a failed drag, before anything is pressed", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    const error = await probe
      .dragBy({ element: missingElement(), as: "the node" }, 60, -20)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TargetNotVisibleError);
    expect(isTracedError(error) && error.probeAction.action).toEqual({
      kind: "drag",
      from: "the node",
      to: "by (60, -20)",
    });
    expect(probe.trace.format()).toMatch(/drag the node -> by \(60, -20\) <-- FAILED$/);
    expect(page.kinds()).toEqual([]);
  });

  it("records a dragBy that succeeds as one drag line, to where it ended", async () => {
    const page = new FakePage();
    const probe = probeOn(page);
    await probe.dragBy({ element: button, as: "the node" }, 60, -20);
    expect(probe.trace.actions.map((entry) => entry.action)).toEqual([
      { kind: "drag", from: "the node", to: "(200, 100)" },
    ]);
  });

  it("reports each action as it happens, for a live log", async () => {
    const page = new FakePage();
    const seen: string[] = [];
    const probe = new Probe(page, { settleMs: 0, onAction: (a) => seen.push(a.kind) });
    await probe.click(button);
    await probe.press("Enter");
    expect(seen).toEqual(["click", "press"]);
  });
});

describe("configuration", () => {
  it("with() makes a variant without disturbing the original", async () => {
    const page = new FakePage();
    const slow = probeOn(page);
    const precise = slow.with({ jitterPx: 0, stepPx: 4 });
    await precise.click(button);
    const fineMoves = page.moves().length;
    page.events.length = 0;
    await slow.click(button);
    expect(fineMoves).toBeGreaterThan(page.moves().length);
  });

  it("settles after each action, because a burst with no gap is what nobody does", async () => {
    const page = new FakePage();
    await new Probe(page, { settleMs: 33 }).click(button);
    expect(page.events.at(-1)).toEqual({ type: "wait", ms: 33 });
  });
});
