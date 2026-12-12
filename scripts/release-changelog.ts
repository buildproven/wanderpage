// @design DES-REL-RELEASE
import { compareVersions } from "../bin/local-edition.js";

/**
 * Why CHANGELOG.md is not ready for `version`, or undefined when it is: it needs a `## <version>` entry, and its first `## ` entry must
 * start with a version that is not older than `version`. That is the rule the CHANGELOG test applies on push (BUI-2137): it reads the first
 * `## ` heading of any kind, so a heading such as `## Unreleased` above the versions fails here too, before the release bumps, branches or
 * commits.
 */
export function changelogProblem(changelog: string, version: string): string | undefined {
  const fix = `Add a "## ${version}" entry to CHANGELOG.md on main first (in its own PR), then run the release again.`;
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`^## ${escaped}(?=\\s|$)`, "m").test(changelog)) return `CHANGELOG.md has no entry for ${version}. ${fix}`;
  const title = /^## (.+)$/m.exec(changelog)?.[1] ?? "";
  const first = /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(title)?.[1];
  if (first === undefined)
    return `CHANGELOG.md's first entry "## ${title}" does not start with a version. Put the "## ${version}" entry first in CHANGELOG.md on main (in its own PR), then run the release again.`;
  if (compareVersions(first, version) < 0) return `CHANGELOG.md's first entry is ${first}, older than the next version ${version}. ${fix}`;
  return undefined;
}
