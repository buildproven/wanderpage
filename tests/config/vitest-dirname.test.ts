import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../../vitest.config";
import { repoRoot } from "../helpers/workspace";

// @verifies ARCH-QA, SN-11
describe("BUI-2770 vitest.config.ts loads as a native module", () => {
  it("BUI-2770 uses no __dirname, which vitest 5 warns about, and keeps the @ alias on the repository root", async () => {
    expect(await readFile(join(repoRoot, "vitest.config.ts"), "utf8")).not.toContain("__dirname");
    expect(config.resolve?.alias).toEqual({ "@": repoRoot });
  });
});
