import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MockAIProvider } from "@/lib/ai/provider";
import { createDraft } from "@/lib/automation/draft-tools";
import { readDraft } from "@/lib/automation/local";
import { publishHeartbeatMs, publishSite, type PublishProgress } from "@/lib/automation/publish-tools";
import { createPhotoFolder, createTempWorkspace, removeTempWorkspace } from "../helpers/workspace";

const offline = {
  aiProvider: new MockAIProvider(),
  inferDestinations: async () => [],
  enrichDestination: async () => ({ introduction: "", facts: [], sources: [] }),
};
const heartbeatMs = 20;
let workspace = "",
  photos = "",
  sites = 0;

async function draft() {
  const root = join(workspace, `site-${++sites}`);
  await mkdir(root, { recursive: true });
  const { slug } = await createDraft(root, { folder: photos, people: "include", locationPrivacy: "hidden" }, offline);
  return { root, slug };
}

type Sent = { progress: number; total: number; message: string };
/** A client that records each notification and lets a build wait until `count` more have arrived, so no test depends on machine speed. */
function recorder(fail: (sent: Sent) => boolean = () => false) {
  const sent: Sent[] = [];
  const notify = vi.fn<PublishProgress["notify"]>(async ({ params }) => {
    sent.push(params);
    if (fail(params)) throw new Error("client went away");
  });
  const more = async (count: number) => {
    const goal = sent.length + count;
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(goal), { timeout: 10_000, interval: 5 });
  };
  return { sent, notify, more };
}
const write = async (site: string, leak: boolean) => {
  await mkdir(join(site, "out/site"), { recursive: true });
  await writeFile(join(site, "out/site/index.html"), leak ? "<p>/Users/alice/Pictures/IMG_1.jpg</p>" : "<p>Clean</p>");
};
const rising = (sent: Sent[]) => sent.every((item, index) => index === 0 || item.progress > sent[index - 1]!.progress);

beforeAll(async () => {
  workspace = await createTempWorkspace("mcp-heartbeat");
  photos = await createPhotoFolder(workspace, { count: 4 });
});
afterAll(async () => {
  if (workspace) await removeTempWorkspace(workspace);
});
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

// @verifies DES-MCP-PUBLISH, ARCH-MCP, REQ-MCP-8
describe("BUI-2522 publish_site keeps reporting while a long step runs", () => {
  it("REQ-MCP-8 the heartbeat fits several times in the MCP client's default 60 s timeout", () => {
    expect(publishHeartbeatMs).toBe(10_000);
  });

  it("REQ-MCP-8 repeats progress during the rollback rebuild after a failed scan, always rising", async () => {
    const { root, slug } = await draft(),
      { sent, notify, more } = recorder();
    let builds = 0;
    const buildSite = async (site: string) => {
      if (++builds === 2) await more(3);
      await write(site, builds === 1);
    };
    await expect(publishSite(root, slug, { buildSite, heartbeatMs }, { progressToken: "t", notify })).rejects.toThrow(
      /Privacy validation failed/
    );
    expect(builds).toBe(2);
    expect(sent.filter(item => /restoring the draft/i.test(item.message)).length).toBeGreaterThanOrEqual(3);
    expect(rising(sent)).toBe(true);
    expect(sent.every(item => item.progress < item.total)).toBe(true);
    expect((await readDraft(root, slug)).published).toBe(false);
  }, 60_000);

  it("REQ-MCP-8 repeats progress during a long export and stops when the publish ends", async () => {
    const { root, slug } = await draft(),
      { sent, notify, more } = recorder();
    const buildSite = async (site: string) => {
      await more(3);
      await write(site, false);
    };
    await publishSite(root, slug, { buildSite, heartbeatMs }, { progressToken: "t", notify });
    expect(rising(sent)).toBe(true);
    expect(sent.map(item => item.progress).filter(Number.isInteger)).toEqual([0, 1, 2]);
    const count = sent.length;
    await new Promise(resolve => setTimeout(resolve, heartbeatMs * 5));
    expect(sent).toHaveLength(count);
  }, 60_000);

  it("REQ-MCP-8 finishes the rollback when its heartbeats cannot be sent", async () => {
    const { root, slug } = await draft(),
      { notify, more } = recorder(item => !Number.isInteger(item.progress));
    let builds = 0;
    const buildSite = async (site: string) => {
      if (++builds === 2) await more(2);
      await write(site, builds === 1);
    };
    await expect(publishSite(root, slug, { buildSite, heartbeatMs }, { progressToken: 0, notify })).rejects.toThrow(
      /Privacy validation failed/
    );
    expect(builds).toBe(2);
    expect((await readDraft(root, slug)).published).toBe(false);
  }, 60_000);

  it("REQ-MCP-8 sends no heartbeat when the call carries no progress token", async () => {
    const { root, slug } = await draft(),
      { notify } = recorder();
    const buildSite = async (site: string) => {
      await new Promise(resolve => setTimeout(resolve, heartbeatMs * 5));
      await write(site, false);
    };
    await publishSite(root, slug, { buildSite, heartbeatMs }, { notify });
    expect(notify).not.toHaveBeenCalled();
  }, 60_000);
});
