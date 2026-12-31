import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareVersions, lockedVersions, overridesFor, parseVersion, rangeAdmits, workspaceOverrides } from "./helpers/dependency-floors";
import { repoRoot } from "./helpers/workspace";

// First patched releases of the advisories of 2026-12 (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525, GHSA-2xrw-5p2q-h55j,
// GHSA-p9q2-3w37-w9wr), and the last vulnerable release of each line.
const ADVISED = [
  { name: "ws", major: 8, floor: "8.23.4", vulnerable: "8.23.3" },
  { name: "js-yaml", major: 4, floor: "4.3.3", vulnerable: "4.3.2" },
  { name: "minimatch", major: 11, floor: "11.0.25", vulnerable: "11.0.24" },
];
const lockfile = readFileSync(join(repoRoot, "pnpm-lock.yaml"), "utf8");
const overrides = workspaceOverrides(readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8"));

// @verifies REQ-DEPS-4, REQ-DEPS-5, ARCH-RELEASE, SN-11
describe("advisories of December 2026", () => {
  it.each(ADVISED)("locks every $name $major.x at or above $floor", ({ name, major, floor }) => {
    const onLine = [...(lockedVersions(lockfile).get(name) ?? [])].filter(version => parseVersion(version)[0] === major);
    expect(onLine.length, `${name}@${major}.x is not in the lockfile`).toBeGreaterThan(0);
    expect(onLine.filter(version => compareVersions(version, floor) < 0)).toEqual([]);
  });

  it.each(ADVISED)("has an override of $name, and none that admits $vulnerable", ({ name, vulnerable }) => {
    const ranges = overridesFor(overrides, name);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.filter(([, range]) => rangeAdmits(range, vulnerable))).toEqual([]);
  });
});
