/**
 * What a real DOM makes of the keystrokes `Probe` emits.
 *
 * The fake records `keyboard.press("Control+Z")` as one opaque string. A
 * browser turns it into a sequence of `keydown`/`keyup` with modifier flags,
 * and that sequence — not the string — is what application code reads.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Probe, TargetNotVisibleError, isTracedError } from "../../src/index.js";
import type { PageLike } from "../../src/index.js";
import { clearEvents, loggedEvents, openFixture } from "./fixture.js";

test.beforeEach(async ({ page }) => {
  await openFixture(page);
});

/**
 * #15. What a chord's letter looks like on arrival. A person pressing Ctrl+Z
 * sends `key: "z"`, `code: "KeyZ"`, `shiftKey: false`; Ctrl+Shift+Z sends
 * `"Z"` with `shiftKey: true`. Playwright, given `"Control+Z"`, sends `"Z"`
 * with Shift up — so a handler written as `event.key === "z"` never fires.
 * The README's chords are the cases, plus the capital that used to misfire.
 */
for (const [written, key, code] of [
  ["Control+z", "z", "KeyZ"],
  ["Control+Z", "z", "KeyZ"],
  ["Control+s", "s", "KeyS"],
] as const) {
  test(`press("${written}") arrives as a keyboard sends Ctrl+${key}`, async ({ page }) => {
    const probe = new Probe(page, { settleMs: 5 });
    await clearEvents(page);
    await probe.press(written);

    const events = await loggedEvents(page);
    expect(events.map((event) => [event.type, event.key, event.code])).toEqual([
      ["keydown", "Control", "ControlLeft"],
      ["keydown", key, code],
      ["keyup", key, code],
      ["keyup", "Control", "ControlLeft"],
    ]);

    const [, chord] = events;
    expect(chord).toMatchObject({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false });

    // Nothing left held: the following keystroke is not silently a chord.
    await clearEvents(page);
    await probe.press("a");
    const after = await loggedEvents(page);
    expect(after.every((event) => !event.ctrlKey && !event.shiftKey)).toBe(true);
  });
}

test('press("Control+Shift+Z") keeps the capital, because Shift is down', async ({ page }) => {
  const probe = new Probe(page, { settleMs: 5 });
  await clearEvents(page);
  await probe.press("Control+Shift+Z");

  const events = await loggedEvents(page);
  expect(events.map((event) => [event.type, event.key, event.code])).toEqual([
    ["keydown", "Control", "ControlLeft"],
    ["keydown", "Shift", "ShiftLeft"],
    ["keydown", "Z", "KeyZ"],
    ["keyup", "Z", "KeyZ"],
    ["keyup", "Shift", "ShiftLeft"],
    ["keyup", "Control", "ControlLeft"],
  ]);
  expect(events[2]).toMatchObject({ ctrlKey: true, shiftKey: true });
});

/**
 * #28. A lone capital is typed with Shift held, as a person types it: a
 * `Shift` keydown, the letter with `shiftKey: true`, the `Shift` keyup.
 * Playwright, given `"Z"`, sends the letter with Shift up, which no keyboard
 * produces.
 */
test('press("Z") holds Shift around the letter, as a keyboard sends a capital', async ({
  page,
}) => {
  const probe = new Probe(page, { settleMs: 5 });
  await clearEvents(page);
  await probe.press("Z");

  const events = await loggedEvents(page);
  expect(events.map((event) => [event.type, event.key, event.code])).toEqual([
    ["keydown", "Shift", "ShiftLeft"],
    ["keydown", "Z", "KeyZ"],
    ["keyup", "Z", "KeyZ"],
    ["keyup", "Shift", "ShiftLeft"],
  ]);
  expect(events[1]).toMatchObject({ shiftKey: true, ctrlKey: false });

  // A lower-case letter is unchanged: no Shift.
  await clearEvents(page);
  await probe.press("z");
  expect((await loggedEvents(page)).map((event) => [event.type, event.key, event.shiftKey])).toEqual([
    ["keydown", "z", false],
    ["keyup", "z", false],
  ]);
});

/**
 * #40. The probe types as a US keyboard: every character a US keyboard
 * shifts arrives with Shift held around it and the US key code Playwright
 * already sends for it, and the field receives the character.
 */
const US_SHIFTED: Array<[string, string]> = [
  ["~", "Backquote"],
  ["!", "Digit1"],
  ["@", "Digit2"],
  ["#", "Digit3"],
  ["$", "Digit4"],
  ["%", "Digit5"],
  ["^", "Digit6"],
  ["&", "Digit7"],
  ["*", "Digit8"],
  ["(", "Digit9"],
  [")", "Digit0"],
  ["_", "Minus"],
  ["+", "Equal"],
  ["{", "BracketLeft"],
  ["}", "BracketRight"],
  ["|", "Backslash"],
  [":", "Semicolon"],
  ['"', "Quote"],
  ["<", "Comma"],
  [">", "Period"],
  ["?", "Slash"],
];

for (const [char, code] of US_SHIFTED) {
  test(`press(${JSON.stringify(char)}) holds Shift, as a US keyboard types it`, async ({ page }) => {
    const probe = new Probe(page, { settleMs: 5 });
    const input = page.locator("#text-input");
    await probe.click(input);
    await clearEvents(page);
    await probe.press(char);

    const events = await loggedEvents(page);
    expect(events.map((event) => [event.type, event.key ?? event.value, event.code, event.shiftKey])).toEqual([
      ["keydown", "Shift", "ShiftLeft", true],
      ["keydown", char, code, true],
      ["input", char, undefined, false],
      ["keyup", char, code, true],
      ["keyup", "Shift", "ShiftLeft", false],
    ]);
    expect(await input.inputValue()).toBe(char);
  });
}

test("type() holds Shift for every US-shifted character, and not for the rest", async ({
  page,
}) => {
  const probe = new Probe(page, { settleMs: 5, typeDelayMs: 1 });
  const input = page.locator("#text-input");
  const text = 'a=1; b: "x" <y> ~z? 2+2';
  await probe.click(input);
  await clearEvents(page);
  await probe.type(text);

  const downs = (await loggedEvents(page)).filter((event) => event.type === "keydown");
  const shifted = new Set('~!@#$%^&*()_+{}|:"<>?');
  // Each character is one keydown, preceded by a Shift keydown exactly when
  // a US keyboard shifts it.
  const expected: Array<[string, boolean]> = [];
  for (const char of text) {
    if (shifted.has(char)) expected.push(["Shift", true]);
    expected.push([char, shifted.has(char)]);
  }
  expect(downs.map((event) => [event.key, event.shiftKey])).toEqual(expected);
  expect(await input.inputValue()).toBe(text);
});

for (const [written, char, code] of [
  ["Control+!", "!", "Digit1"],
  ["Control++", "+", "Equal"],
] as const) {
  test(`press("${written}") holds Shift as well, as a US keyboard sends it`, async ({ page }) => {
    // Ctrl+! on a US keyboard is Ctrl+Shift+1: the `!` arrives with both held.
    const probe = new Probe(page, { settleMs: 5 });
    await clearEvents(page);
    await probe.press(written);
    const events = await loggedEvents(page);
    expect(events.map((event) => [event.type, event.key])).toEqual([
      ["keydown", "Control"],
      ["keydown", "Shift"],
      ["keydown", char],
      ["keyup", char],
      ["keyup", "Shift"],
      ["keyup", "Control"],
    ]);
    expect(events[2]).toMatchObject({ ctrlKey: true, shiftKey: true, code });
  });
}

test("a press sequence arrives in order, each key released", async ({ page }) => {
  const probe = new Probe(page, { settleMs: 5 });
  await clearEvents(page);
  await probe.press(["Escape", "Enter"]);

  expect((await loggedEvents(page)).map((event) => [event.type, event.key])).toEqual([
    ["keydown", "Escape"],
    ["keyup", "Escape"],
    ["keydown", "Enter"],
    ["keyup", "Enter"],
  ]);
});

test("type() reaches a real field, one keystroke at a time", async ({ page }) => {
  const probe = new Probe(page, { settleMs: 5, typeDelayMs: 1 });
  const input = page.locator("#text-input");

  await probe.click(input);
  await clearEvents(page);
  await probe.type("Hi!");

  const events = await loggedEvents(page);
  // Per character, with the field's value updating as it goes — not one
  // `insertText` that a field listening for keystrokes never notices. The
  // capital is typed with Shift held around it (#28), as a person types it,
  // and so is the `!`, which a US keyboard shifts too (#40).
  expect(events.map((event) => [event.type, event.key ?? event.value, event.shiftKey])).toEqual([
    ["keydown", "Shift", true],
    ["keydown", "H", true],
    ["input", "H", false],
    ["keyup", "H", true],
    ["keyup", "Shift", false],
    ["keydown", "i", false],
    ["input", "Hi", false],
    ["keyup", "i", false],
    ["keydown", "Shift", true],
    ["keydown", "!", true],
    ["input", "Hi!", false],
    ["keyup", "!", true],
    ["keyup", "Shift", false],
  ]);
  expect(await input.inputValue()).toBe("Hi!");
});

test("the trace records what the browser was actually asked to do", async ({ page }) => {
  const probe = new Probe(page, { settleMs: 5 });
  await clearEvents(page);
  await probe.click(page.locator("#target-button"));
  await probe.press("Escape");

  // The trace is this library's debugging surface, and the fast suite checks
  // its contents. What it cannot check is that the actions it lists happened
  // against a browser at all.
  expect(probe.trace.actions.map((entry) => entry.action.kind)).toEqual(["click", "press"]);
  expect(probe.trace.format()).toContain("press Escape");
  expect(
    (await loggedEvents(page)).filter((event) => event.type === "click" || event.type === "keydown"),
  ).toHaveLength(2);
});

/**
 * The last two are #24: what the page believes is still *held* after a
 * release that failed.
 *
 * A browser does not refuse a `keyboard.up` of its own accord, so the
 * failure is injected — a `PageLike` wrapping the real page, which releases
 * the key and then reports a failure, the way a page that navigates or
 * closes as the release lands does. Everything after the injection is
 * Chromium: which keyups it received, and what modifier flags it puts on the
 * next action. That second part is the half the fake cannot reach, and it is
 * the entire cost of the bug — not the action that failed, but a later,
 * innocent one arriving shifted, which in this library's own use means every
 * subsequent step of a scenario quietly lies.
 */
function wedgedRelease(page: Page, wedged: string): PageLike {
  return {
    mouse: page.mouse,
    // Written out rather than spread: `page.keyboard` is a class instance,
    // and spreading one copies no methods.
    keyboard: {
      press: (key, options) => page.keyboard.press(key, options),
      down: (key) => page.keyboard.down(key),
      up: async (key) => {
        await page.keyboard.up(key);
        if (key === wedged) throw new Error(`the ${key} release reported a failure`);
      },
      type: (text, options) => page.keyboard.type(text, options),
      insertText: (text) => page.keyboard.insertText(text),
    },
    waitForTimeout: (ms) => page.waitForTimeout(ms),
  };
}

test("a release that fails still releases the other modifiers", async ({ page }) => {
  const probe = new Probe(wedgedRelease(page, "Control"), { settleMs: 5 });
  await clearEvents(page);

  // The click itself works, so the failing release is the only thing wrong
  // and the caller is told about it rather than left guessing.
  const failure = await probe
    .click(page.locator("#target-button"), { modifiers: ["Shift", "Control"] })
    .catch((error: unknown) => error);
  expect((failure as Error).message).toContain("the Control release reported a failure");

  // Both releases were attempted: `Control` first, then the one the old
  // `finally` abandoned the moment `Control` threw.
  expect((await loggedEvents(page)).filter((e) => e.type === "keyup").map((e) => e.key)).toEqual([
    "Control",
    "Shift",
  ]);

  // And the assertion no fake can make: the next click is an ordinary click.
  // With `Shift` still held it arrives as a shift-click, and a UI that
  // shift-clicks to extend a selection does something else entirely.
  await clearEvents(page);
  await new Probe(page, { settleMs: 5 }).click(page.locator("#target-button"));
  const [next] = (await loggedEvents(page)).filter((e) => e.type === "click");
  expect(next).toMatchObject({ shiftKey: false, ctrlKey: false });
});

test("the action's own failure survives a release that fails after it", async ({ page }) => {
  const probe = new Probe(wedgedRelease(page, "Control"), { settleMs: 5 });
  await clearEvents(page);

  // `#hidden-box` is `display: none`, so the drag fails while resolving its
  // destination — after the press, with both modifiers held: the one page
  // state that reaches both faults at once.
  const failure = await probe
    .drag({ x: 150, y: 150 }, page.locator("#hidden-box"), { modifiers: ["Shift", "Control"] })
    .catch((error: unknown) => error);

  // A throwing `finally` discards the exception in flight, so this used to
  // be the release's plain `Error` — losing the class a caller branches on
  // and the annotation #21 exists to attach.
  expect(failure).toBeInstanceOf(TargetNotVisibleError);
  expect(isTracedError(failure) && failure.probeAction.action.kind).toBe("drag");

  expect((await loggedEvents(page)).filter((e) => e.type === "keyup").map((e) => e.key)).toEqual([
    "Control",
    "Shift",
  ]);

  // Nothing left held — not the modifiers, and not the button either (#18).
  await clearEvents(page);
  await new Probe(page, { settleMs: 5 }).click(page.locator("#target-button"));
  const [click] = (await loggedEvents(page)).filter((e) => e.type === "click");
  expect(click).toMatchObject({ shiftKey: false, ctrlKey: false, buttons: 0, detail: 1 });
});
