import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// @verifies REQ-REL-01
describe("cross-spawn security advisory", () => {
  it("does not lock a vulnerable cross-spawn 7 release", () => {
    const lock = readFileSync("pnpm-lock.yaml", "utf8");
    expect(lock).not.toMatch(/cross-spawn@7\.0\.\d+:/);
    expect(lock).toMatch(/cross-spawn@7\.(?:[1-9]\d*|0\d+)\.\d+:/);
  });
});
