// BUI-2762: README.md documents the hosted MCP setup: migrations 0006 and 0007, the GitHub OAuth app, and the settings the code reads.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "../helpers/workspace";

const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
const section = readme.slice(readme.indexOf("## Hosted MCP server"), readme.indexOf("## How it is built and verified"));
const envExample = readFileSync(join(repoRoot, ".env.example"), "utf8");

// @verifies DES-WEB-MCP, ARCH-WEB-STORY
describe("README hosted MCP setup", () => {
  it("has a hosted MCP section before the verification section", () => {
    expect(readme.indexOf("## Hosted MCP server")).toBeGreaterThan(-1);
    expect(section.length).toBeGreaterThan(200);
  });

  it("links migrations 0006 and 0007, and both files exist", () => {
    for (const file of ["0006_oauth_grants.sql", "0007_mcp_owner_bindings.sql"]) {
      expect(section).toContain(`db/migrations/${file}`);
      expect(existsSync(join(repoRoot, "db", "migrations", file))).toBe(true);
    }
  });

  it("tells the operator to apply every migration in numeric order, not only the two sign-in ones", () => {
    expect(section.replace(/\s+/g, " ")).toMatch(
      /apply every pending file in \[`db\/migrations`\]\(db\/migrations\) by hand, in number order/
    );
  });

  it("explains the GitHub OAuth app and its callback URL", () => {
    expect(section).toMatch(/GitHub OAuth app/i);
    expect(section).toContain("/oauth/github/callback");
    expect(existsSync(join(repoRoot, "app", "oauth", "github", "callback", "route.ts"))).toBe(true);
  });

  it("names every WANDERPAGE_OAUTH_* and GitHub setting that .env.example lists", () => {
    const names = [
      ...envExample.matchAll(/^(WANDERPAGE_(?:OAUTH|GITHUB_OAUTH)_[A-Z_]+|OWNER_GITHUB_LOGIN|WANDERPAGE_OWNER_SUBJECT)=/gm),
    ].map(match => match[1]);
    expect(names.length).toBeGreaterThanOrEqual(6);
    for (const name of names) expect(section).toContain(name);
  });

  it("does not present WANDERPAGE_MCP_SESSION_KEY as a setting to set, because no code reads it", () => {
    expect(section).toMatch(/`WANDERPAGE_MCP_SESSION_KEY` is not a setting/);
    expect(envExample).not.toContain("WANDERPAGE_MCP_SESSION_KEY");
  });
});
