import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client, DEFAULT_REQUEST_TIMEOUT_MSEC, SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MockAIProvider } from "@/lib/ai/provider";
import type { PublishOptions } from "@/lib/automation/publish-tools";
import { runStaticExport } from "@/lib/static-export-run";
import { createServer } from "@/mcp/server";
import { createPhotoFolder, createTempWorkspace, removeTempWorkspace, repoRoot } from "../helpers/workspace";

/**
 * BUI-2524: how long `publish_site` builds, measured against a client's tool-call timeout.
 *
 * Findings these tests keep true:
 * - The MCP client's default tool-call timeout is `DEFAULT_REQUEST_TIMEOUT_MSEC` (60 s). A client that sets `resetTimeoutOnProgress`
 *   starts the timeout again on each progress notification.
 * - `publish_site` sends its first notification before the export starts and the next one only after the export ends, so the export
 *   (the one long stage) runs inside a single timeout window. A progress-resetting client does not get more time for the export.
 * - Whether Claude Desktop resets its own timeout on progress is not shown by these tests (they use the MCP client SDK, not Claude
 *   Desktop); check it in Claude Desktop itself.
 *
 * Set WANDERPAGE_MEASURE_PUBLISH=1 to also time the real static export against the SDK default.
 */
const offline = {
  aiProvider: new MockAIProvider(),
  inferDestinations: async () => [],
  enrichDestination: async () => ({ introduction: "", facts: [], sources: [] }),
};

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** A build that takes `ms` and then writes a clean shareable site. */
const slowBuild = (ms: number) => async (site: string) => {
  await pause(ms);
  await mkdir(join(site, "out/site"), { recursive: true });
  await writeFile(join(site, "out/site/index.html"), "<p>Clean</p>");
};

let workspace = "",
  photos = "",
  sites = 0;

async function connect(root: string, publishing?: PublishOptions) {
  const server = createServer({ root, dependencies: offline, publishing });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

async function draft() {
  const root = join(workspace, `site-${++sites}`);
  await mkdir(root, { recursive: true });
  const response = await (
    await connect(root)
  ).callTool({ name: "create_draft", arguments: { folder: photos, people: "include", locationPrivacy: "hidden" } });
  const text = (response.content as Array<{ text?: string }>)[0]?.text ?? "";
  expect(response.isError, text).not.toBe(true);
  return { root, slug: JSON.parse(text).slug as string };
}

beforeAll(async () => {
  workspace = await createTempWorkspace("mcp-timeout");
  photos = await createPhotoFolder(workspace, { count: 8 });
});
afterAll(async () => {
  if (workspace) await removeTempWorkspace(workspace);
});
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

// @verifies DES-MCP-PUBLISH, ARCH-MCP
describe("BUI-2524 publish_site build time against the client's tool-call timeout", () => {
  // @verifies REQ-MCP-8
  it("BUI-2524 the SDK default tool-call timeout is 60 seconds", () => {
    expect(DEFAULT_REQUEST_TIMEOUT_MSEC).toBe(60_000);
  });

  // @verifies REQ-MCP-8
  it("BUI-2524 the export is the one long stage: the longest gap between notifications is the build", async () => {
    const { root, slug } = await draft();
    const buildMs = 600,
      times: number[] = [];
    const client = await connect(root, { buildSite: slowBuild(buildMs) });
    const started = performance.now();
    const response = await client.callTool(
      { name: "publish_site", arguments: { slug } },
      { onprogress: () => void times.push(performance.now()) }
    );
    const finished = performance.now();
    expect(response.isError).not.toBe(true);
    expect(times).toHaveLength(3);
    const [export0, scan, deploy] = times as [number, number, number];
    // Windows between the call, its notifications and its answer, in order.
    const windows = [export0 - started, scan - export0, deploy - scan, finished - deploy];
    const longest = Math.max(...windows);
    expect(windows[1]).toBeGreaterThanOrEqual(buildMs - 50);
    expect(longest).toBe(windows[1]);
  }, 120_000);

  // @verifies REQ-MCP-8
  it("BUI-2524 a client that resets its timeout on progress still times out when the export outlasts one timeout window", async () => {
    const { root, slug } = await draft();
    const deploy = vi.fn(async () => undefined);
    const client = await connect(root, { buildSite: slowBuild(1_500), deploy });
    const timeout = 500,
      progress = vi.fn();
    const error = await client
      .callTool({ name: "publish_site", arguments: { slug } }, { timeout, resetTimeoutOnProgress: true, onprogress: progress })
      .then(
        () => undefined,
        (caught: unknown) => caught
      );
    expect(error).toBeInstanceOf(SdkError);
    expect((error as SdkError).code).toBe(SdkErrorCode.RequestTimeout);
    // The one notification before the export did reset the window, yet the export still outlasted it.
    expect(progress).toHaveBeenCalledTimes(1);
  }, 120_000);

  // @verifies REQ-MCP-8
  it("BUI-2524 a client that resets its timeout on progress succeeds when the export fits one timeout window", async () => {
    const { root, slug } = await draft();
    const client = await connect(root, { buildSite: slowBuild(100) });
    const progress = vi.fn();
    const response = await client.callTool(
      { name: "publish_site", arguments: { slug } },
      { timeout: 20_000, resetTimeoutOnProgress: true, onprogress: progress }
    );
    expect(response.isError).not.toBe(true);
    expect(progress).toHaveBeenCalledTimes(3);
  }, 120_000);
});

// Opt-in: a real `next build` takes long and its time depends on the host, so a hard limit would make a normal run flaky.
describe.skipIf(process.env.WANDERPAGE_MEASURE_PUBLISH !== "1")("BUI-2524 real static export time", () => {
  // @verifies REQ-MCP-8
  it("BUI-2524 the real static export finishes inside the SDK default tool-call timeout", async () => {
    const started = performance.now();
    await runStaticExport(repoRoot);
    const elapsedMs = Math.round(performance.now() - started);
    console.info(`BUI-2524 static export: ${elapsedMs} ms of ${DEFAULT_REQUEST_TIMEOUT_MSEC} ms`);
    expect(elapsedMs).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MSEC);
  }, 600_000);
});
