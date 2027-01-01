import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTempWorkspace, repoRoot } from "../helpers/workspace";

const execute = promisify(execFile);
const workflow = await readFile(join(repoRoot, ".github/workflows/quality.yml"), "utf8");
const lines = workflow.split("\n");
const pkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };

/** The lines of a job (jobs sit at 2 spaces) up to the next job or top-level key. */
function jobLines(id: string): string[] {
  const start = lines.indexOf(`  ${id}:`);
  expect(start, `quality.yml has no ${id} job`).toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line) || /^\S/.test(line)) break;
    body.push(line);
  }
  return body;
}

/** The ids a job lists under `needs:`, whether it writes one id or a list. */
function needs(id: string): string[] {
  const body = jobLines(id);
  const at = body.findIndex(line => /^ {4}needs:/.test(line));
  if (at < 0) return [];
  const inline = /^ {4}needs:\s*(\S.*)$/.exec(body[at]!)?.[1];
  if (inline) return [inline.trim()];
  const out: string[] = [];
  for (const line of body.slice(at + 1)) {
    const item = /^ {6}- ([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (!item?.[1]) break;
    out.push(item[1]);
  }
  return out;
}

/** The job's `if:` condition (inline or block scalar), as one line. */
function condition(id: string): string {
  const body = jobLines(id);
  const at = body.findIndex(line => /^ {4}if:/.test(line));
  expect(at, `${id} has no if condition`).toBeGreaterThanOrEqual(0);
  const parts = [body[at]!.replace(/^ {4}if:\s*\|?\s*/, "")];
  for (const line of body.slice(at + 1)) {
    if (!/^ {6}/.test(line)) break;
    parts.push(line.trim());
  }
  return parts.join(" ");
}

/** Every line of every `run:` script in a job, trimmed (a one-line `run: command` counts too). */
function runCommands(id: string): string[] {
  const body = jobLines(id);
  const out: string[] = [];
  for (let at = 0; at < body.length; at++) {
    const inline = /^ {8}run: (?!\|\s*$)(\S.*)$/.exec(body[at]!)?.[1];
    if (inline) out.push(inline.trim());
    if (!/^ {8}run: \|\s*$/.test(body[at]!)) continue;
    for (const line of body.slice(at + 1)) {
      if (line.trim() && !line.startsWith(" ".repeat(10))) break;
      if (line.trim()) out.push(line.trim());
    }
  }
  return out;
}

/** The run script of one step of a job. */
function stepScript(id: string, name: string): string {
  const body = jobLines(id);
  const start = body.findIndex(line => line.trim() === `- name: ${name}`);
  expect(start, `${id} has no ${name} step`).toBeGreaterThanOrEqual(0);
  const step: string[] = [];
  for (const line of body.slice(start + 1)) {
    if (/^ {6}- name:/.test(line)) break;
    step.push(line);
  }
  const runAt = step.findIndex(line => /^ {8}run: \|\s*$/.test(line));
  expect(runAt, `${name} step has no run block`).toBeGreaterThanOrEqual(0);
  return step
    .slice(runAt + 1)
    .filter(line => line === "" || line.startsWith(" ".repeat(10)))
    .map(line => line.slice(10))
    .join("\n");
}

/** The commands of `pnpm run test`, in order. */
const testScriptParts = pkg.scripts.test!.split("&&").map(part => part.trim());

/** True when a workflow command runs a part of the test script, directly or through `pnpm run <script>`. */
function runsPart(command: string, part: string): boolean {
  if (command.includes(part)) return true;
  const named = /pnpm run ([\w:-]+)/.exec(command)?.[1];
  return named !== undefined && pkg.scripts[named] === part;
}

const jobsThatRunTheSuite = ["tests", "browser-tests"];

// @verifies REQ-REL-04
describe("BUI-2959: the complete suite runs in two parallel jobs", () => {
  it("has a tests job and a browser-tests job that wait only for detect-maturity, so they start together", () => {
    for (const id of jobsThatRunTheSuite) expect(needs(id), `${id} needs`).toEqual(["detect-maturity"]);
  });

  it("makes summary need both jobs and fail when either one fails, is cancelled, or does not finish", async () => {
    const summary = jobLines("summary");
    const summaryNeeds = needs("summary");
    for (const id of jobsThatRunTheSuite) expect(summaryNeeds, `summary needs ${id}`).toContain(id);

    const step = summary.join("\n").split("      - name: Enforce check results")[1]!;
    const env: Record<string, string> = {};
    for (const [, name, job] of step.matchAll(/^ {10}([A-Z_]+): \$\{\{ needs\.([A-Za-z0-9_-]+)\.result \}\}$/gm)) env[name!] = job!;
    const script = stepScript("summary", "Enforce check results");

    const results = async (override: Record<string, string>) =>
      execute("bash", ["-e", "-c", script], {
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          GITHUB_STEP_SUMMARY: "/dev/null",
          ...Object.fromEntries(Object.entries(env).map(([name, job]) => [name, override[job] ?? "success"])),
        },
      });

    await expect(results({})).resolves.toMatchObject({ stdout: expect.stringContaining("Quality gate passed") });
    for (const id of jobsThatRunTheSuite) {
      expect(Object.values(env), `the enforce step reads the result of ${id}`).toContain(id);
      await expect(results({ [id]: "skipped" }), `${id} skipped`).resolves.toBeDefined();
      for (const result of ["failure", "cancelled"])
        await expect(results({ [id]: result }), `${id} ${result}`).rejects.toMatchObject({
          code: 1,
          stdout: expect.stringContaining(`${id}(${result})`),
        });
    }
  });

  it("runs every command of the test script, the unit tests in tests and the rest in browser-tests", () => {
    const [unit, ...browser] = testScriptParts;
    expect(unit, "the test script starts with the unit tests").toBe("vitest run");
    expect(browser.length, "the test script has browser commands after the unit tests").toBeGreaterThan(0);

    // The Build step of tests runs `pnpm run build`, which is also a part of the test script; only the test step counts here.
    const unitCommands = stepScript("tests", "Run affected tests").split("\n");
    expect(
      unitCommands.some(command => runsPart(command, unit!)),
      "tests runs the unit tests"
    ).toBe(true);
    for (const part of browser)
      expect(
        unitCommands.some(command => runsPart(command, part)),
        `tests does not run ${part}`
      ).toBe(false);

    const browserCommands = runCommands("browser-tests");
    let last = -1;
    for (const part of browser) {
      const at = browserCommands.findIndex(command => runsPart(command, part));
      expect(at, `browser-tests runs ${part}`).toBeGreaterThan(last);
      last = at;
    }
    expect(
      browserCommands.some(command => runsPart(command, unit!)),
      "browser-tests does not repeat the unit tests"
    ).toBe(false);
  });

  it("runs no step that still holds the whole test script in one step", () => {
    for (const id of jobsThatRunTheSuite)
      for (const command of runCommands(id)) expect(command, `${id}: ${command}`).not.toMatch(/pnpm run test(\s|$)/);
  });

  it("runs browser-tests on the same conditions as tests, and only when the complete suite runs", () => {
    const testsCondition = condition("tests");
    const browserCondition = condition("browser-tests");
    for (const part of testsCondition.split("&&").map(piece => piece.trim())) expect(browserCondition, part).toContain(part);
    expect(browserCondition).toContain("needs.detect-maturity.outputs.full-suite == 'true'");
    expect(testsCondition, "tests still runs the lint, type and build steps on every run").not.toContain("full-suite");
  });

  it("gives browser-tests the installs the browser commands need", () => {
    const commands = runCommands("browser-tests");
    expect(commands.some(command => command.includes("pnpm exec playwright install"))).toBe(true);
    expect(commands.some(command => command.includes("install-cmd"))).toBe(true);
  });
});

// The decision step both jobs rely on. It runs here in a scratch git repository.
let workspace: string;
let repo: string;
const shas: Record<string, string> = {};
const cleanEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  NODE_ENV: "test" as const,
};

async function git(...args: string[]): Promise<string> {
  const { stdout } = await execute("git", args, { cwd: repo, env: cleanEnv });
  return stdout.trim();
}

async function commit(label: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  await git("add", "-A");
  await git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", label);
  shas[label] = await git("rev-parse", "HEAD");
}

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "wanderpage-test-scope-"));
  repo = join(workspace, "repo");
  await mkdir(repo);
  await git("init", "-q");
  await commit("no-policy", { "app.ts": "1" });
  await commit("policy", { ".buildproven/test-impact.json": '{"a":1}' });
  await commit("app-change", { "app.ts": "2" });
  await commit("workflow-only", { ".github/workflows/quality.yml": "x" });
  await commit("policy-only", { ".buildproven/test-impact.json": '{"a":2}' });
  await commit("policy-and-app", { ".buildproven/test-impact.json": '{"a":3}', "app.ts": "3" });
});

afterAll(async () => {
  await removeTempWorkspace(workspace);
});

async function fullSuite(event: string, base: string, head: string): Promise<string> {
  const output = join(workspace, `output-${Object.keys(shas).length}-${event}-${base.slice(0, 6)}-${head.slice(0, 6)}`);
  await writeFile(output, "");
  const script = join(workspace, "scope.sh");
  await writeFile(script, stepScript("detect-maturity", "Decide whether the complete suite runs"));
  await execute("bash", [script], {
    cwd: repo,
    env: { ...cleanEnv, GITHUB_OUTPUT: output, EVENT_NAME: event, BASE_SHA: base, HEAD_SHA: head },
  });
  const value = /^full-suite=(.*)$/m.exec(await readFile(output, "utf8"))?.[1];
  expect(value, "the step writes full-suite").toBeDefined();
  return value!;
}

// @verifies REQ-REL-04
describe("BUI-2959: the decision to run the complete suite", () => {
  const at = async (label: string) => {
    await git("checkout", "-q", shas[label]!);
    return shas[label]!;
  };
  const zeros = "0000000000000000000000000000000000000000";

  it("is exposed as a detect-maturity output that both jobs read", () => {
    expect(jobLines("detect-maturity").join("\n")).toContain("full-suite: ${{ steps.test-scope.outputs.full-suite }}");
  });

  it("runs the complete suite on the first push of a branch, where the base is the all-zero SHA", async () => {
    const head = await at("policy-and-app");
    await expect(fullSuite("push", zeros, head)).resolves.toBe("true");
    await expect(fullSuite("push", "", head)).resolves.toBe("true");
  });

  it("runs the complete suite when the base has no test-impact policy and application code changed", async () => {
    const head = await at("app-change");
    await expect(fullSuite("pull_request", shas["no-policy"]!, head)).resolves.toBe("true");
  });

  it("runs the complete suite when the policy changed together with application code", async () => {
    const head = await at("policy-and-app");
    await expect(fullSuite("pull_request", shas["policy-only"]!, head)).resolves.toBe("true");
  });

  it("runs only the affected tests when the policy is unchanged", async () => {
    const head = await at("app-change");
    await expect(fullSuite("push", shas["policy"]!, head)).resolves.toBe("false");
  });

  it("runs no complete suite when only generated quality policy files changed", async () => {
    const head = await at("policy-only");
    await expect(fullSuite("push", shas["workflow-only"]!, head)).resolves.toBe("false");
  });

  it("runs no complete suite on a schedule or a manual run", async () => {
    const head = await at("policy-and-app");
    await expect(fullSuite("schedule", "", head)).resolves.toBe("false");
    await expect(fullSuite("workflow_dispatch", "", head)).resolves.toBe("false");
  });

  it("runs no complete suite in a repository without a test-impact policy", async () => {
    const head = await at("no-policy");
    await expect(fullSuite("push", zeros, head)).resolves.toBe("false");
  });

  it("keeps the same three complete-suite cases as the tests job", () => {
    const script = stepScript("tests", "Run affected tests");
    expect(script.match(/pnpm run test:unit/g)).toHaveLength(3);
    expect(script).toContain("Running the complete test suite.");
  });
});
