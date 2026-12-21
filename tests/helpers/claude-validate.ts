// One `claude plugin validate .` per test worker, for every REQ-PLUGIN-1 check.
// The CLI runs with its own empty HOME and no nonessential traffic: with the real HOME it read and locked the owner's ~/.claude.json
// next to every running Claude session and loaded their plugins, which took 20 s on a loaded machine (keel gate 150d7b0, 2026-12-12).
// It runs asynchronously, so a slow CLI never blocks the worker's timers, and has one named limit sized for a loaded runner (P-NAMED-WAITS).
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { removeTempWorkspace, repoRoot } from "./workspace";

const execute = promisify(execFile);

/** How long the CLI may take to start and validate on a loaded machine. */
export const claudeValidateLimitMs = 60_000;
/** The test timeout for a test that awaits {@link validatePlugin}: the CLI limit plus room for the test's own checks. */
export const claudeValidateTestTimeoutMs = claudeValidateLimitMs + 10_000;

export type PluginValidation =
  { missing: string; status?: undefined; output?: undefined } | { missing?: undefined; status: number; output: string };

/** The environment the CLI runs in: PATH to find it, a private HOME, and nothing of the owner's sessions or tokens. */
export function isolatedClaudeEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    NODE_ENV: "test",
  };
}

type Run = { status: number; output: string; error?: NodeJS.ErrnoException & { killed?: boolean } };

async function run(args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
  try {
    const { stdout, stderr } = await execute("claude", args, { cwd: repoRoot, env, encoding: "utf8", timeout: claudeValidateLimitMs });
    return { status: 0, output: `${stdout}${stderr}` };
  } catch (caught) {
    const error = caught as NodeJS.ErrnoException & { killed?: boolean; stdout?: string; stderr?: string; code?: number | string };
    if (error.killed) throw new Error(`claude ${args.join(" ")} did not finish in ${claudeValidateLimitMs / 1000} s`);
    return { status: typeof error.code === "number" ? error.code : 1, output: `${error.stdout ?? ""}${error.stderr ?? ""}`, error };
  }
}

async function validate(): Promise<PluginValidation> {
  const home = await mkdtemp(join(tmpdir(), "wanderpage-claude-home-"));
  try {
    const env = isolatedClaudeEnv(home);
    const probe = await run(["--version"], env);
    if (probe.error?.code === "ENOENT") return { missing: `claude CLI not found on PATH (${probe.error.message})` };
    if (probe.status !== 0) return { missing: `claude --version exited ${probe.status}` };
    const { status, output } = await run(["plugin", "validate", "."], env);
    return { status, output };
  } finally {
    await removeTempWorkspace(home);
  }
}

let cached: Promise<PluginValidation> | undefined;

/** The result of `claude plugin validate .` at the repo root, run once per worker; `missing` says why it could not run. */
export function validatePlugin(): Promise<PluginValidation> {
  cached ??= validate();
  return cached;
}
