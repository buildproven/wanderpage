import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeValidateTestTimeoutMs, validatePlugin } from "../helpers/claude-validate";
import { repoRoot } from "../helpers/workspace";

/** The `tests` job of the quality workflow, from its key to the next job key. */
async function testsJob(): Promise<string> {
  const workflow = await readFile(join(repoRoot, ".github/workflows/quality.yml"), "utf8");
  const match = /^ {2}tests:\n([\s\S]*?)(?=^ {2}[a-z][a-z-]*:\n)/m.exec(workflow);
  if (!match) throw new Error("quality.yml has no tests job");
  return match[1]!;
}

// @verifies REQ-PLUGIN-1, ARCH-MCP
describe("BUI-2833: CI runs `claude plugin validate .`", () => {
  it("installs a pinned Claude Code CLI in the tests job before any test step runs", async () => {
    const job = await testsJob();
    const install = /npm install -g @anthropic-ai\/claude-code@(\d+\.\d+\.\d+)\b/.exec(job);
    expect(install, "the tests job installs @anthropic-ai/claude-code at an exact version").not.toBeNull();
    expect(job).not.toMatch(/@anthropic-ai\/claude-code(@latest)?(\s|$)/);

    const installAt = job.indexOf("Install Claude Code CLI");
    const firstTestStep = job.indexOf("- name: Run affected tests");
    expect(installAt, "install step exists").toBeGreaterThan(-1);
    expect(installAt, "install step comes before the first test step").toBeLessThan(firstTestStep);
    expect(job.slice(installAt, firstTestStep)).toContain("claude --version");
  });

  it(
    "finds the CLI on PATH when it runs in GitHub Actions, so REQ-PLUGIN-1 never skips there",
    { timeout: claudeValidateTestTimeoutMs },
    async ctx => {
      if (process.env.GITHUB_ACTIONS !== "true") return ctx.skip("not running in GitHub Actions");
      const validation = await validatePlugin();
      expect(validation.missing, "the claude CLI is installed in CI").toBeUndefined();
      expect(validation.status, validation.output).toBe(0);
      expect(validation.output).toMatch(/Validation passed/i);
    }
  );
});
