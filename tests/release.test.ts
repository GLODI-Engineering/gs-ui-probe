import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The package is consumed from git by tag, so the tag, the manifest and the README's install
// line must name the same release. v0.4.2 and v0.4.3 shipped a manifest saying 0.4.1 (#34).
const root = new URL("../", import.meta.url);
const version: string = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).version;
const readme = readFileSync(new URL("README.md", root), "utf8");

describe("a release names itself once", () => {
  it("README's install lines pin the tag of package.json's version", () => {
    const pins = [...readme.matchAll(/gs-ui-probe#(v[0-9][^\s`]*)/g)].map((m) => m[1]);
    expect(pins.length).toBeGreaterThan(0);
    for (const pin of pins) {
      expect(pin).toBe(`v${version}`);
    }
  });
});
