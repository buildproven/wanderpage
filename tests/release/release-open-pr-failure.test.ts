import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeTempWorkspace, repoRoot } from "../helpers/workspace";

// These tests spawn git, npm and Node while heavy builds run in parallel, so the 5 s default is too tight.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const execute = promisify(execFile);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))) as NodeJS.ProcessEnv;
let sandbox = "",
  work = "",
  fakeBin = "",
  npmMismatchBin = "";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: cleanEnv(),
  }).trim();
const openReleasePr = (bump: string, binDirs: string[]) =>
  execute(process.execPath, [join(repoRoot, "node_modules/tsx/dist/cli.mjs"), join(repoRoot, "scripts/release-open-pr.ts"), bump], {
    cwd: work,
    env: {
      ...cleanEnv(),
      PATH: `${binDirs.join(delimiter)}${delimiter}${process.env.PATH ?? ""}`,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr })
  );

const manifestFixture = '{\n  "name": "fixture",\n  "version": "1.2.3"\n}\n';
const pluginFixture = '{\n  "name": "fixture",\n  "version": "1.2.3"\n}\n';

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "wanderpage-release-failure-"));
  fakeBin = join(sandbox, "bin");
  npmMismatchBin = join(sandbox, "npm-mismatch-bin");
  await mkdir(fakeBin);
  await mkdir(npmMismatchBin);
  await writeFile(join(fakeBin, "gh"), '#!/bin/sh\necho "https://github.com/example/fixture/pull/1"\n');
  await chmod(join(fakeBin, "gh"), 0o755);
  // A stand-in npm that edits package.json like `npm version` does but reports a different version than the plan.
  await writeFile(
    join(npmMismatchBin, "npm"),
    "#!/bin/sh\nsed 's/1.2.3/9.9.9/' package.json > package.json.tmp && mv package.json.tmp package.json\necho v9.9.9\n"
  );
  await chmod(join(npmMismatchBin, "npm"), 0o755);
  const origin = join(sandbox, "origin.git");
  work = join(sandbox, "work");
  git(sandbox, "init", "--bare", "-b", "main", origin);
  git(sandbox, "clone", origin, work);
  git(work, "checkout", "-b", "main");
  await writeFile(join(work, "package.json"), '{\n  "name": "fixture",\n  "version": "1.2.3"\n}\n');
  await writeFile(join(work, "manifest.json"), manifestFixture);
  await mkdir(join(work, ".claude-plugin"));
  await writeFile(join(work, ".claude-plugin/plugin.json"), pluginFixture);
  await writeFile(join(work, "CHANGELOG.md"), "# Changelog\n\n## 1.2.4 — 2026-11-22\n\n- Patch.\n");
  git(work, "add", ".");
  git(work, "commit", "-m", "init");
  git(work, "push", "-u", "origin", "main");
});
afterAll(async () => {
  if (sandbox) await removeTempWorkspace(sandbox);
});
beforeEach(() => {
  git(work, "checkout", "main");
  for (const stale of git(work, "branch", "--list", "chore/release-*", "--format=%(refname:short)").split("\n").filter(Boolean))
    git(work, "branch", "-D", stale);
  git(work, "reset", "--hard", "origin/main");
  git(work, "clean", "-fd");
  if (git(work, "ls-remote", "--heads", "origin", "chore/release-v1.2.4")) git(work, "push", "origin", "--delete", "chore/release-v1.2.4");
});

// @verifies DES-REL-RELEASE, ARCH-RELEASE, REQ-REL-02
describe("REQ-REL-02 release PR leaves main clean when a step fails before the release branch exists", () => {
  it("REQ-REL-02 restores the bumped version files when creating the branch fails", async () => {
    // The branch name is taken, so `git checkout -b` fails after `npm version` already edited package.json.
    git(work, "branch", "chore/release-v1.2.4");
    const outcome = await openReleasePr("patch", [fakeBin]);
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain("Release PR setup failed");
    expect(outcome.stderr).toContain("Restored the version files on main");
    expect(outcome.stderr).not.toContain("git branch -D");
    expect(git(work, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(JSON.parse(await readFile(join(work, "package.json"), "utf8")).version).toBe("1.2.3");
    expect(git(work, "ls-remote", "--heads", "origin", "chore/release-v1.2.4")).toBe("");
  });

  it("REQ-REL-02 restores package.json when npm bumps to a version other than the planned one", async () => {
    const outcome = await openReleasePr("patch", [npmMismatchBin, fakeBin]);
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain("npm bumped to 9.9.9");
    expect(outcome.stderr).toContain("Restored the version files on main");
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(JSON.parse(await readFile(join(work, "package.json"), "utf8")).version).toBe("1.2.3");
  });

  it("REQ-REL-02 still names the branch to remove when a step fails after the branch exists", async () => {
    // No `gh` on PATH ahead of a failing stand-in: this one exits 1, so the failure comes after the branch was committed and pushed.
    const failingGh = join(sandbox, "failing-gh-bin");
    await mkdir(failingGh, { recursive: true });
    await writeFile(join(failingGh, "gh"), "#!/bin/sh\nexit 1\n");
    await chmod(join(failingGh, "gh"), 0o755);
    const outcome = await openReleasePr("patch", [failingGh]);
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain('Left on branch "chore/release-v1.2.4"');
    expect(outcome.stderr).toContain("git branch -D chore/release-v1.2.4");
    expect(outcome.stderr).not.toContain("Restored the version files");
  });
});
