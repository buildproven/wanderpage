import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "../helpers/workspace";

const read = (file: string) => readFile(join(repoRoot, file), "utf8");

/** Every `page.tsx` under `app/`, as a repo-relative path with forward slashes. */
async function appPages(directory = join(repoRoot, "app")): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await appPages(path)));
    else if (entry.name === "page.tsx") found.push(relative(repoRoot, path).split("\\").join("/"));
  }
  return found.sort();
}

// Pages the static export builds as they are (BUI-2804): a new page must be added here, or get an `assets/` counterpart, on purpose.
const exportedUnchanged = ["app/demo/page.tsx", "app/studio/page.tsx"];

// @verifies REQ-KEELCFG-3, ARCH-QA
describe("BUI-2804 REQ-KEELCFG-3: review rules are checked before the first gate", () => {
  it("tells a builder to check its diff against REVIEW.md before the first gate", async () => {
    const instructions = await read(".claude/CLAUDE.md");
    expect(instructions).toMatch(/^## Before the first gate$/m);
    expect(instructions).toMatch(/REVIEW\.md[\s\S]*before you run `keel gate`/);
    expect(await read("REVIEW.md")).toMatch(/^## Always check$/m);
  });

  it("gives every page under app/ a decision about the static export", async () => {
    const script = await read("scripts/static-export.ts");
    const serverOnly = [...script.matchAll(/^\s*"(app\/[^"]+)",$/gm)].map(match => match[1]!);
    const replaced = [...script.matchAll(/join\(root, "assets\/[^"]+"\),\s*join\(buildRoot, "(app\/[^"]+)"\)/g)].map(match => match[1]!);
    expect(serverOnly.length).toBeGreaterThan(0);
    expect(replaced.length).toBeGreaterThan(0);
    const undecided = (await appPages()).filter(
      page =>
        !serverOnly.some(prefix => page === prefix || page.startsWith(`${prefix}/`)) &&
        !replaced.includes(page) &&
        !exportedUnchanged.includes(page)
    );
    // A page left undecided would reach the static export without its `assets/` counterpart, or break the export build.
    expect(undecided).toEqual([]);
  });

  it("lists no exported-unchanged page that is gone, server-only, or replaced", async () => {
    const script = await read("scripts/static-export.ts");
    const pages = await appPages();
    for (const page of exportedUnchanged) {
      expect(pages).toContain(page);
      expect(script).not.toContain(`"${page.replace(/\/page\.tsx$/, "")}"`);
      expect(script).not.toContain(`join(buildRoot, "${page}")`);
    }
  });

  it("names the assets counterpart of each replaced page", async () => {
    const script = await read("scripts/static-export.ts");
    for (const [, asset] of script.matchAll(/join\(root, "(assets\/[^"]+\.tsx)"\)/g)) {
      expect(await read(asset!)).not.toBe("");
    }
  });
});
