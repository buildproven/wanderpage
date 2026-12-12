import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareVersions, lockedVersions, overridesFor, parseVersion, rangeAdmits, workspaceOverrides } from "./helpers/dependency-floors";
import { repoRoot } from "./helpers/workspace";

// The advised major lines and first patched releases that REQ-DEPS-4 names (docs/REQUIREMENTS.md).
const FLOORS: { name: string; major: number; floor: string }[] = [
  { name: "fast-uri", major: 4, floor: "4.2.3" },
  { name: "qs", major: 6, floor: "6.16.1" },
  { name: "js-yaml", major: 4, floor: "4.3.2" },
  { name: "vite", major: 8, floor: "8.1.6" },
  { name: "node-forge", major: 1, floor: "1.4.3" },
  { name: "postcss-selector-parser", major: 7, floor: "7.1.6" },
  { name: "minimatch", major: 11, floor: "11.0.1" },
];
// The vulnerable versions the earlier overrides admitted, which REQ-DEPS-5 names.
const STALE: { name: string; version: string }[] = [
  { name: "fast-uri", version: "4.2.1" },
  { name: "qs", version: "6.16.0" },
  { name: "minimatch", version: "10.2.5" },
];

/** Versions on `major` that `lockfile` locks below `floor`; throws when the line is not locked at all. */
function lockedBelowFloor(lockfile: string, name: string, major: number, floor: string): string[] {
  const onLine = [...(lockedVersions(lockfile).get(name) ?? [])].filter(version => parseVersion(version)[0] === major);
  if (onLine.length === 0) throw new Error(`${name}@${major}.x is not in the lockfile`);
  return onLine.filter(version => compareVersions(version, floor) < 0);
}

/** Probe versions on the floor's major line that sit below the floor: the line's first release and the release just before the floor. */
function probesBelow(floor: string): string[] {
  const [major = 0, minor = 0, patch = 0] = parseVersion(floor);
  const probes = [`${major}.0.0`];
  if (patch > 0) probes.push(`${major}.${minor}.${patch - 1}`);
  else if (minor > 0) probes.push(`${major}.${minor - 1}.999`);
  return probes.filter(probe => compareVersions(probe, floor) < 0);
}

/** `selector: range admits version` for every override of `name` in `workspace` that admits one of `versions`. */
function admittingOverrides(workspace: string, name: string, versions: string[]): string[] {
  return overridesFor(workspaceOverrides(workspace), name).flatMap(([selector, range]) =>
    versions.filter(version => rangeAdmits(range, version)).map(version => `${selector}: "${range}" admits ${version}`)
  );
}

const lockfile = readFileSync(join(repoRoot, "pnpm-lock.yaml"), "utf8");
const workspace = readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8");

// @verifies REQ-DEPS-4, ARCH-RELEASE, SN-11
describe("REQ-DEPS-4: advised dependencies are locked at or above their patched floors", () => {
  it.each(FLOORS)("every locked $name $major.x is at or above $floor", ({ name, major, floor }) => {
    expect(lockedBelowFloor(lockfile, name, major, floor)).toEqual([]);
  });

  it("finds a locked version below its floor, ignores other major lines, and fails when the line is missing", () => {
    const sample = "packages:\n\n  qs@6.16.0:\n  qs@5.2.1:\n\nsnapshots:\n\n  '@scope/qs@1.0.0':\n  qs@6.16.1:\n";
    expect(lockedBelowFloor(sample, "qs", 6, "6.16.1")).toEqual(["6.16.0"]);
    expect(lockedBelowFloor("snapshots:\n\n  qs@6.16.1:\n  qs@5.2.1:\n", "qs", 6, "6.16.1")).toEqual([]);
    expect(() => lockedBelowFloor(sample, "vite", 8, "8.1.6")).toThrow(/vite@8\.x is not in the lockfile/);
  });
});

// @verifies REQ-DEPS-5, ARCH-RELEASE, SN-11
describe("REQ-DEPS-5: dependency overrides admit no version below a patched floor", () => {
  it.each(STALE)("$name has an override and none of its overrides admits $version", ({ name, version }) => {
    expect(overridesFor(workspaceOverrides(workspace), name).length, `${name} has no override in pnpm-workspace.yaml`).toBeGreaterThan(0);
    expect(admittingOverrides(workspace, name, [version])).toEqual([]);
  });

  it.each(FLOORS)("no override of $name admits a $major.x version below $floor", ({ name, floor }) => {
    expect(admittingOverrides(workspace, name, probesBelow(floor))).toEqual([]);
  });

  it("flags a bare or selector override that admits a version below the floor and accepts one that does not", () => {
    const sample = 'overrides:\n  qs: ">=6.16.0"\n  "vite@>=8.0.0 <8.1.6": ">=8.1.5 <9"\n  "@scope/qs": ">=0"\nnext: 1\n';
    expect(admittingOverrides(sample, "qs", ["6.16.0"])).toEqual(['qs: ">=6.16.0" admits 6.16.0']);
    expect(admittingOverrides(sample, "vite", probesBelow("8.1.6"))).toEqual(['vite@>=8.0.0 <8.1.6: ">=8.1.5 <9" admits 8.1.5']);
    expect(admittingOverrides('overrides:\n  qs: ">=6.16.1"\n', "qs", probesBelow("6.16.1"))).toEqual([]);
    expect(() => admittingOverrides('overrides:\n  qs: "^6.16.0"\n', "qs", ["6.16.0"])).toThrow(/unsupported override comparator/);
  });

  it("probes the line's first release and the release just before the floor", () => {
    expect(probesBelow("6.16.1")).toEqual(["6.0.0", "6.16.0"]);
    expect(probesBelow("8.1.0")).toEqual(["8.0.0", "8.0.999"]);
    expect(probesBelow("11.0.0")).toEqual([]);
  });
});
