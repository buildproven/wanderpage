import { spawn } from "node:child_process";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchedDirectly } from "@/lib/launched-directly";
import { createTempWorkspace, removeTempWorkspace, repoRoot } from "../helpers/workspace";

let workspace = "",
  linkedProject = "",
  site = "";
beforeAll(async () => {
  workspace = await createTempWorkspace("launched-directly");
  site = join(workspace, "site");
  await mkdir(site);
  linkedProject = join(workspace, "linked-project");
  await symlink(repoRoot, linkedProject, "dir");
});
afterAll(async () => {
  if (workspace) await removeTempWorkspace(workspace);
});

/** Runs a script from an empty folder, with no database, host or token settings, so it can neither deploy nor migrate anything. */
function start(project: string, script: string) {
  return new Promise<{ output: string; code: number | null }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "" },
      child = spawn(
        process.execPath,
        [join(project, "node_modules/tsx/dist/cli.mjs"), "--tsconfig", join(project, "tsconfig.json"), join(project, script)],
        { cwd: site, env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }
      );
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => (output += String(chunk)));
    child.on("error", reject);
    child.on("close", code => resolve({ output, code }));
  });
}

// @verifies DES-CLI-LAUNCH, DES-CLI-TRIP, ARCH-CLI
describe("BUI-2529 a script started through a symlinked project path runs", () => {
  it("BUI-2529 deploy says there is no site instead of exiting silently", async () => {
    const { output, code } = await start(linkedProject, "scripts/deploy.ts");
    expect(output).toMatch(/Nothing was deployed: .*does not exist/);
    expect(code).toBe(1);
  }, 90_000);

  it("BUI-2529 migrate prints why it skips instead of exiting silently", async () => {
    const { output, code } = await start(linkedProject, "scripts/migrate.ts");
    expect(output.trim()).not.toBe("");
    expect(code).toBe(0);
  }, 90_000);

  it("BUI-2529 tells a direct launch from an import, a missing path and no path", () => {
    const script = join(repoRoot, "scripts/deploy.ts"),
      url = pathToFileURL(script).href;
    expect(launchedDirectly(url, script)).toBe(true);
    expect(launchedDirectly(url, join(linkedProject, "scripts/deploy.ts"))).toBe(true);
    expect(launchedDirectly(url, join(repoRoot, "scripts/migrate.ts"))).toBe(false);
    expect(launchedDirectly(url, join(repoRoot, "scripts/no-such-file.ts"))).toBe(false);
    expect(launchedDirectly(url, "")).toBe(false);
  });
});
