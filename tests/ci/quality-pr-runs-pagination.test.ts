import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTempWorkspace, repoRoot } from "../helpers/workspace";

const run = promisify(execFile);
const lines = (await readFile(join(repoRoot, ".github/workflows/quality.yml"), "utf8")).split("\n");

// Returns the run script of the "Detect pull request coverage" step, unindented.
function coverageScript(): string {
  const start = lines.findIndex(line => line.trim() === "- name: Detect pull request coverage");
  expect(start, "quality.yml has no Detect pull request coverage step").toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {6}- name:/.test(line) || /^ {2}\S/.test(line)) break;
    body.push(line);
  }
  const runAt = body.findIndex(line => /^ {8}run: \|\s*$/.test(line));
  expect(runAt, "the step has no run block").toBeGreaterThanOrEqual(0);
  return body
    .slice(runAt + 1)
    .filter(line => line === "" || line.startsWith("          "))
    .map(line => line.slice(10))
    .join("\n");
}

const QUALITY = ".github/workflows/quality.yml";
const OTHER = ".github/workflows/release.yml";

// One actions/runs page: the given run paths, out of totalCount runs in all pages.
function page(totalCount: number, ...paths: string[]): string {
  return JSON.stringify({
    total_count: totalCount,
    workflow_runs: paths.map(path => ({ event: "pull_request", head_sha: "abc123", path, conclusion: null })),
  });
}
const others = (count: number) => Array.from({ length: count }, () => OTHER);

let workspace: string;
let caseCount = 0;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "wanderpage-pr-runs-pages-"));
});

afterAll(async () => {
  await removeTempWorkspace(workspace);
});

type Result = { prCovered: string; stdout: string; runsCalls: string[] };

// Runs the step for a push to feature/x with one ready pull request into main.
// pages[N-1] answers the actions/runs request for page N; null fails like an HTTP error.
async function coverage(pages: (string | null)[]): Promise<Result> {
  const dir = join(workspace, `case-${(caseCount += 1)}`);
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(dir, "pulls.json"), JSON.stringify([{ number: 7, draft: false, base: { ref: "main" } }]));
  for (const [index, reply] of pages.entries()) {
    if (reply !== null) await writeFile(join(dir, `runs-${index + 1}.json`), reply);
  }
  const calls = join(dir, "gh-calls");
  const fakeGh = [
    "#!/bin/bash",
    `printf '%s\\n' "$*" >> "${calls}"`,
    'case "$4" in',
    `*/pulls) cat "${join(dir, "pulls.json")}"; exit 0 ;;`,
    "*/actions/runs)",
    "  n=1",
    '  for arg in "$@"; do case "$arg" in page=*) n="${arg#page=}" ;; esac; done',
    `  file="${dir}/runs-$n.json"`,
    '  if [ -f "$file" ]; then cat "$file"; exit 0; fi',
    '  echo "gh: HTTP 502" >&2; exit 1',
    "  ;;",
    "esac",
    'echo "unexpected gh call: $*" >&2; exit 2',
    "",
  ].join("\n");
  await writeFile(join(bin, "gh"), fakeGh);
  await chmod(join(bin, "gh"), 0o755);
  const output = join(dir, "github-output");
  await writeFile(output, "");
  await writeFile(calls, "");
  const scriptPath = join(dir, "step.sh");
  await writeFile(scriptPath, coverageScript());
  const { stdout } = await run("bash", [scriptPath], {
    env: {
      NODE_ENV: "test",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: output,
      REPOSITORY: "buildproven/wanderpage",
      REPOSITORY_OWNER: "buildproven",
      WORKFLOW_REF: "buildproven/wanderpage/.github/workflows/quality.yml@refs/heads/feature/x",
      HEAD_SHA: "abc123",
      EVENT_NAME: "push",
      REF_TYPE: "branch",
      REF_NAME: "feature/x",
      PR_RUN_WAIT_ATTEMPTS: "1",
      PR_RUN_WAIT_SECONDS: "0",
    },
  });
  const outputs = Object.fromEntries(
    (await readFile(output, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map(line => line.split("=", 2) as [string, string])
  );
  const runsCalls = (await readFile(calls, "utf8")).split("\n").filter(line => line.includes("/actions/runs"));
  return { prCovered: outputs["pr-covered"]!, stdout, runsCalls };
}

const runsCall = "api --method GET repos/buildproven/wanderpage/actions/runs -f event=pull_request -f head_sha=abc123";
const pageCall = (n: number) => `${runsCall} -f page=${n}`;

// @verifies REQ-INST-3
describe("BUI-2408 the push run finds the pull_request run of quality.yml on any page of actions/runs", () => {
  it("finds a quality.yml run that is past the first page of 30 runs", async () => {
    const result = await coverage([page(31, ...others(30)), page(31, QUALITY)]);
    expect(result.prCovered).toBe("true");
    expect(result.runsCalls).toEqual([runsCall, pageCall(2)]);
  });

  it("reads every page before it decides that no quality.yml run exists", async () => {
    const result = await coverage([page(65, ...others(30)), page(65, ...others(30)), page(65, ...others(5))]);
    expect(result.prCovered).toBe("false");
    expect(result.runsCalls).toEqual([runsCall, pageCall(2), pageCall(3)]);
    expect(result.stdout).toContain("No pull_request run of .github/workflows/quality.yml started for abc123");
  });

  it("stops at the first page that holds a quality.yml run", async () => {
    const result = await coverage([page(40, ...others(29), QUALITY), page(40, ...others(10))]);
    expect(result.prCovered).toBe("true");
    expect(result.runsCalls).toEqual([runsCall]);
  });

  it("stops at an empty page even when total_count says more runs exist", async () => {
    const result = await coverage([page(1200, ...others(30)), page(1200)]);
    expect(result.prCovered).toBe("false");
    expect(result.runsCalls).toEqual([runsCall, pageCall(2)]);
  });

  it("runs every check and warns when a later page fails", async () => {
    for (const second of [null, '{"message":"Resource not accessible by integration"}']) {
      const result = await coverage([page(31, ...others(30)), second]);
      expect(result.prCovered, String(second)).toBe("false");
      expect(result.stdout).toContain("::warning::Could not list pull_request runs for abc123; this push runs every check.");
    }
  });
});
