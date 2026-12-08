/**
 * The browser half of the suite. See `tests/browser/fixture.ts` for why it
 * exists; this file only says how to run it.
 *
 * `testMatch` is `*.browser.ts` rather than the usual `*.spec.ts` because
 * vitest — which runs the fast, browser-free suite — collects
 * `**\/*.{test,spec}.ts` by default. Two runners in one package need
 * filename patterns that cannot overlap, or `pnpm test` tries to execute a
 * Playwright spec and fails in a way nobody enjoys reading.
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "**/*.browser.ts",
  fullyParallel: true,
  // `open: "never"` so a local run does not launch a browser at someone,
  // while CI still has an HTML report to upload when something fails.
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    // `browserName` rather than `devices["Desktop Chrome"]`: that descriptor
    // can carry `channel: "chrome"`, which asks for a Google Chrome install
    // rather than the Chromium `playwright install` just downloaded.
    browserName: "chromium",
    // Fixed, because the assertions compare coordinates the probe computed
    // from `boundingBox()` against the `clientX`/`clientY` the page
    // received. A viewport that varies by machine moves the fixture's
    // elements and nothing is comparable.
    viewport: { width: 900, height: 600 },
    trace: "retain-on-failure",
  },
});
