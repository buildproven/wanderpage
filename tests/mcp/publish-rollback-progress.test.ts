import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MockAIProvider } from "@/lib/ai/provider";
import { readDraft } from "@/lib/automation/local";
import { publishSite, type PublishProgress } from "@/lib/automation/publish-tools";
import { createServer } from "@/mcp/server";
import { createPhotoFolder, createTempWorkspace, removeTempWorkspace } from "../helpers/workspace";

let workspace = "",
  photos = "",
  sites = 0;
const offline = {
  aiProvider: new MockAIProvider(),
  inferDestinations: async () => [],
  enrichDestination: async () => ({ introduction: "", facts: [], sources: [] }),
};

const write = async (site: string, leak: boolean) => {
  await mkdir(join(site, "out/site"), { recursive: true });
  await writeFile(join(site, "out/site/index.html"), leak ? "<p>/Users/alice/Pictures/IMG_1.jpg</p>" : "<p>Clean</p>");
};

async function draft() {
  const root = join(workspace, `site-${++sites}`);
  await mkdir(root, { recursive: true });
  const server = createServer({ root, dependencies: offline });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const response = await client.callTool({ name: "create_draft", arguments: { folder: photos, people: "include", locationPrivacy: "hidden" } });
  const text = (response.content as Array<{ text?: string }>)[0]?.text ?? "";
  expect(response.isError, text).not.toBe(true);
  return { root, slug: JSON.parse(text).slug as string };
}

type Notification = Parameters<PublishProgress["notify"]>[0];

beforeAll(async () => {
  workspace = await createTempWorkspace("mcp-rollback-progress");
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
describe("REQ-MCP-10 publish_site reports progress during its rollback rebuild", () => {
  // @verifies REQ-MCP-10
  it("REQ-MCP-10 announces the rollback rebuild before it starts, with a progress value above every earlier one", async () => {
    const { root, slug } = await draft();
    const order: string[] = [];
    const notifications: Notification[] = [];
    let builds = 0;
    const notify: PublishProgress["notify"] = async notification => {
      notifications.push(notification);
      order.push(`progress:${notification.params.progress}`);
    };
    await expect(
      publishSite(
        root,
        slug,
        {
          // The first export leaks, so the scan fails and the second export is the rollback rebuild.
          buildSite: async site => {
            order.push(`build:${++builds}`);
            await write(site, builds === 1);
          },
        },
        { progressToken: "rollback-1", notify }
      )
    ).rejects.toThrow();
    expect(builds).toBe(2);
    expect(order).toEqual(["progress:0", "build:1", "progress:1", "progress:3", "build:2"]);
    const progress = notifications.map(item => item.params.progress);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(new Set(progress).size).toBe(progress.length);
    const rollback = notifications.at(-1)!;
    expect(rollback.params).toMatchObject({ progressToken: "rollback-1", total: 4, message: expect.stringMatching(/restor|roll/i) });
    expect((await readDraft(root, slug)).published).toBe(false);
  }, 120_000);

  // @verifies REQ-MCP-10
  it("REQ-MCP-10 announces the rollback rebuild when the first export itself fails", async () => {
    const { root, slug } = await draft();
    const notify = vi.fn<PublishProgress["notify"]>(async () => undefined);
    let builds = 0;
    await expect(
      publishSite(
        root,
        slug,
        {
          buildSite: async site => {
            if (++builds === 1) throw new Error("export exploded");
            await write(site, false);
          },
        },
        { progressToken: 5, notify }
      )
    ).rejects.toThrow(/export exploded/);
    expect(builds).toBe(2);
    expect(notify.mock.calls.map(([item]) => item.params.progress)).toEqual([0, 3]);
  }, 120_000);

  // @verifies REQ-MCP-10
  it("REQ-MCP-10 sends no rollback notification when the call carries no progress token", async () => {
    const { root, slug } = await draft();
    const notify = vi.fn<PublishProgress["notify"]>(async () => undefined);
    let builds = 0;
    await expect(
      publishSite(
        root,
        slug,
        {
          buildSite: async site => {
            await write(site, ++builds === 1);
          },
        },
        { notify }
      )
    ).rejects.toThrow();
    expect(builds).toBe(2);
    expect(notify).not.toHaveBeenCalled();
  }, 120_000);

  // @verifies REQ-MCP-10
  it("REQ-MCP-10 still restores the draft and rebuilds when the rollback notification cannot be sent", async () => {
    const { root, slug } = await draft();
    const notify = vi.fn<PublishProgress["notify"]>(async () => {
      throw new Error("client went away");
    });
    let builds = 0;
    // The original failure (the first notification) is the error the caller sees, not the later rollback-notification failure.
    await expect(
      publishSite(
        root,
        slug,
        {
          buildSite: async site => {
            builds += 1;
            await write(site, false);
          },
        },
        { progressToken: 1, notify }
      )
    ).rejects.toThrow(/client went away/);
    expect(builds).toBe(1);
    expect((await readDraft(root, slug)).published).toBe(false);
    expect(notify).toHaveBeenCalledTimes(2);
  }, 120_000);

  // @verifies REQ-MCP-10
  it("REQ-MCP-10 rebuilds out/ after a failed publish even when only the rollback notification fails", async () => {
    const { root, slug } = await draft();
    const notify = vi.fn<PublishProgress["notify"]>(async notification => {
      if (notification.params.progress === 3) throw new Error("client went away");
    });
    let builds = 0;
    await expect(
      publishSite(
        root,
        slug,
        {
          buildSite: async site => {
            await write(site, ++builds === 1);
          },
        },
        { progressToken: 2, notify }
      )
    ).rejects.toThrow(/privacy/i);
    expect(builds).toBe(2);
    expect((await readDraft(root, slug)).published).toBe(false);
  }, 120_000);
});
