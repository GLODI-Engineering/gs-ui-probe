/**
 * What a real DOM makes of the keystrokes `Probe` emits.
 *
 * The fake records `keyboard.press("Control+Z")` as one opaque string. A
 * browser turns it into a sequence of `keydown`/`keyup` with modifier flags,
 * and that sequence — not the string — is what application code reads.
 */
import { expect, test } from "@playwright/test";
import { Probe } from "../../src/index.js";
import { clearEvents, loggedEvents, openFixture } from "./fixture.js";

test.beforeEach(async ({ page }) => {
  await openFixture(page);
});

test('press("Control+Z") arrives as a keydown with ctrlKey set', async ({ page }) => {
  const probe = new Probe(page, { settleMs: 5 });
  await clearEvents(page);
  await probe.press("Control+Z");

  const events = await loggedEvents(page);
  expect(events.map((event) => [event.type, event.key])).toEqual([
    ["keydown", "Control"],
    // Uppercase, and with `shiftKey` false — see the assertion below.
    ["keydown", "Z"],
    ["keyup", "Z"],
    ["keyup", "Control"],
  ]);

  const [, chord] = events;
  expect(chord?.ctrlKey).toBe(true);
  expect(chord?.metaKey).toBe(false);

  // Pinned deliberately, because it is a surprise worth not re-discovering:
  // the key reaching the page is `"Z"`, while `shiftKey` is false. A person
  // pressing Ctrl+Z produces `"z"` with `shiftKey` false, and a handler
  // written as `event.key === "z"` therefore does not fire for this chord.
  // Nothing in the fake suite could see it: the fake stores the whole
  // `"Control+Z"` string and never splits it. Issue filed; the behaviour is
  // Playwright's, and changing what this library forwards is a separate
  // decision from testing it.
  expect(chord?.shiftKey).toBe(false);
  expect(chord?.key).not.toBe("z");

  // Nothing left held: the following keystroke is not silently a chord.
  await clearEvents(page);
  await probe.press("a");
  const after = await loggedEvents(page);
  expect(after.every((event) => !event.ctrlKey)).toBe(true);
});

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
  // `insertText` that a field listening for keystrokes never notices.
  expect(events.map((event) => event.type)).toEqual([
    "keydown",
    "input",
    "keyup",
    "keydown",
    "input",
    "keyup",
    "keydown",
    "input",
    "keyup",
  ]);
  expect(events.filter((event) => event.type === "keydown").map((event) => event.key)).toEqual([
    "H",
    "i",
    "!",
  ]);
  expect(events.filter((event) => event.type === "input").map((event) => event.value)).toEqual([
    "H",
    "Hi",
    "Hi!",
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
