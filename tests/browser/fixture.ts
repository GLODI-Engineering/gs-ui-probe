/**
 * The browser-backed half of this repository's tests.
 *
 * The fast suite runs against `tests/fake-page.ts` and asserts on the calls
 * the probe makes. It is the right test for this library's own arithmetic —
 * interpolation, easing, anchors, modifier bookkeeping — and it stays.
 *
 * What it cannot do is decide what those calls *mean*. Only a browser turns
 * `mouse.down()` + fifty `mouse.move()` + `mouse.up()` into something a
 * listener recognises as a drag; only a browser decides whether two presses
 * coalesce into a `dblclick`; only a browser says what `ctrlKey` is set on.
 * This half drives a real Chromium against `fixture.html` and asserts on the
 * events the page actually received.
 */
import type { Page } from "@playwright/test";

/** One entry of `window.__probeEvents`, as `fixture.html` records it. */
export interface LoggedEvent {
  type: string;
  target: string | null;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  x?: number;
  y?: number;
  button?: number;
  buttons?: number;
  detail?: number;
  deltaX?: number;
  deltaY?: number;
  key?: string;
  code?: string;
  value?: string;
}

/**
 * The fixture is loaded over `file://` from the repository checkout. No
 * server: nothing in these tests needs one, and a `webServer` would add a
 * dependency and a port to a package whose whole point is to have neither.
 */
export const FIXTURE_URL = new URL("./fixture.html", import.meta.url).href;

/** Load the fixture and start recording from empty. */
export async function openFixture(page: Page): Promise<void> {
  await page.goto(FIXTURE_URL);
  await page.waitForFunction(() => typeof window.__clearEvents === "function");
  await clearEvents(page);
}

/** Drop everything recorded so far, so an assertion reads one action. */
export async function clearEvents(page: Page): Promise<void> {
  await page.evaluate(() => window.__clearEvents());
}

/** Everything the page received since the last clear, in order. */
export async function loggedEvents(page: Page): Promise<LoggedEvent[]> {
  return await page.evaluate(() => window.__probeEvents);
}

/**
 * What the fixture's canvas drew: one array of points per stroke.
 *
 * Empty unless the canvas received a press, moves that reported the button
 * held, and a release — which is what makes this the assertion `README.md`'s
 * opening spec was missing.
 */
export async function strokes(page: Page): Promise<Array<Array<{ x: number; y: number }>>> {
  return await page.evaluate(() => window.__strokes);
}

/** Just the event names, so a sequence assertion reads as a sequence. */
export function sequence(events: LoggedEvent[], ...types: string[]): string[] {
  const wanted = new Set(types);
  return events.filter((event) => wanted.has(event.type)).map((event) => event.type);
}

declare global {
  interface Window {
    __probeEvents: LoggedEvent[];
    __strokes: Array<Array<{ x: number; y: number }>>;
    __clearEvents(): void;
  }
}
