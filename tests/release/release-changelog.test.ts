import { describe, expect, it } from "vitest";
import { changelogProblem } from "../../scripts/release-changelog";

// @verifies DES-REL-RELEASE, ARCH-RELEASE, REQ-REL-02
describe("REQ-REL-02 release CHANGELOG check reads the first `## ` entry like the CHANGELOG test (BUI-2412)", () => {
  it("REQ-REL-02 stops when a non-version heading sits above the next version's entry", () => {
    const problem = changelogProblem("# Changelog\n\n## Unreleased\n\n- Later.\n\n## 1.2.4 — 2026-11-22\n\n- Patch.\n", "1.2.4");
    expect(problem).toContain('CHANGELOG.md\'s first entry "## Unreleased" does not start with a version.');
    expect(problem).toContain('Put the "## 1.2.4" entry first in CHANGELOG.md on main');
  });

  it("REQ-REL-02 stops when the first heading only starts with text that is not a version", () => {
    const problem = changelogProblem("# Changelog\n\n## (low) notes\n\n## 1.3.0 — 2026-11-23\n", "1.3.0");
    expect(problem).toContain('"## (low) notes" does not start with a version');
  });

  it("REQ-REL-02 stops when the first entry is older than the next version", () => {
    expect(changelogProblem("# Changelog\n\n## 1.2.3 — 2026-11-20\n\n## 1.2.4 — 2026-11-22\n", "1.2.4")).toContain(
      "CHANGELOG.md's first entry is 1.2.3, older than the next version 1.2.4."
    );
  });

  it("REQ-REL-02 stops when there is no entry for the next version", () => {
    expect(changelogProblem("# Changelog\n\n## 1.2.3 — 2026-11-20\n", "1.2.4")).toContain("CHANGELOG.md has no entry for 1.2.4.");
    expect(changelogProblem("", "1.2.4")).toContain("CHANGELOG.md has no entry for 1.2.4.");
  });

  it("REQ-REL-02 passes when the first entry is the next version or a later one", () => {
    expect(changelogProblem("# Changelog\n\n## 1.2.4 — 2026-11-22\n\n## 1.2.3 — 2026-11-20\n", "1.2.4")).toBeUndefined();
    expect(changelogProblem("# Changelog\n\n## 1.3.0 — 2026-11-23\n\n## 1.2.4 — 2026-11-22\n", "1.2.4")).toBeUndefined();
    expect(changelogProblem("## 1.10.0\n\n## 1.9.0\n", "1.9.0"), "versions compare numerically").toBeUndefined();
  });
});
