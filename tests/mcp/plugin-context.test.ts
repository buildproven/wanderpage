import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { claudeValidateTestTimeoutMs, validatePlugin } from "../helpers/claude-validate";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("REQ-PLUGIN-1 agent instructions stay out of the plugin root (BUI-2413)", () => {
  // @verifies REQ-PLUGIN-1
  it("keeps the agent instructions in .claude/CLAUDE.md, not CLAUDE.md at the plugin root", async () => {
    expect(existsSync(join(repoRoot, "CLAUDE.md"))).toBe(false);
    const instructions = await readFile(join(repoRoot, ".claude/CLAUDE.md"), "utf8");
    expect(instructions).toMatch(/^# CLAUDE\.md/);
    expect(instructions).toMatch(/never identify people, never publish exact GPS/);
    expect(instructions).toMatch(/## Pull requests and merging/);
  });

  // @verifies REQ-PLUGIN-1
  it("points AGENTS.md at .claude/CLAUDE.md so Codex reads the same instructions", async () => {
    const agents = await readFile(join(repoRoot, "AGENTS.md"), "utf8");
    expect(agents).toContain("[`.claude/CLAUDE.md`](.claude/CLAUDE.md)");
    expect(agents).toMatch(/Read that file first and follow it/);
  });

  // @verifies REQ-PLUGIN-1
  it("validates at the repo root with no warnings", { timeout: claudeValidateTestTimeoutMs }, async ctx => {
    const validation = await validatePlugin();
    if (validation.missing !== undefined) {
      const reason = `REQ-PLUGIN-1 context validate skipped: ${validation.missing}`;
      console.warn(reason);
      return ctx.skip(reason);
    }
    const output = validation.output;
    expect(validation.status, output).toBe(0);
    expect(output).toMatch(/Validation passed/i);
    expect(output).not.toMatch(/CLAUDE\.md at the plugin root/);
    expect(output).not.toMatch(/ICON_MISSING/);
    expect(output).not.toMatch(/passed with warnings/i);
    expect(output).not.toMatch(/Found \d+ warning/i);
  });
});
