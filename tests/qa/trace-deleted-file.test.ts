import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { repoRoot } from "../helpers/workspace";

// Inside a git hook GIT_DIR and friends point at the outer repository; the fixture repository must never see them.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))) as NodeJS.ProcessEnv;

// @verifies DES-QA-TRACE
it("BUI-2917: the trace check reads past a tracked file that is deleted but not staged", () => {
  const dir = mkdtempSync(join(tmpdir(), "wanderpage-trace-"));
  try {
    for (const folder of ["scripts", "lib", "docs"]) mkdirSync(join(dir, folder));
    for (const file of ["scripts/trace.ts", "scripts/trace-model.ts"]) cpSync(join(repoRoot, file), join(dir, file));
    for (const doc of ["REQUIREMENTS", "ARCHITECTURE", "DESIGN"]) cpSync(join(repoRoot, `docs/${doc}.md`), join(dir, `docs/${doc}.md`));
    writeFileSync(join(dir, "package.json"), "{}");
    writeFileSync(join(dir, "lib/gone.ts"), "export {};\n");
    const git = (...args: string[]) => expect(spawnSync("git", args, { cwd: dir, env: cleanEnv() }).status).toBe(0);
    git("init", "-q");
    git("add", "-A");
    unlinkSync(join(dir, "lib/gone.ts"));
    const run = spawnSync(join(repoRoot, "node_modules/.bin/tsx"), ["scripts/trace.ts"], { cwd: dir, env: cleanEnv(), encoding: "utf8" });
    expect(run.stderr).not.toContain("ENOENT");
    expect(run.stderr).toContain("Traceability errors");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
