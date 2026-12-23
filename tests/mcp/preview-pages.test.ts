import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import rawManifest from "@/data/trip.demo.json";
import { maxPreviewSheets, photosPerSheet, previewDraft } from "@/lib/automation/publish-tools";
import { TripManifestSchema } from "@/lib/schemas/trip";
import { createServer } from "@/mcp/server";
import { createTempWorkspace, removeTempWorkspace } from "../helpers/workspace";

const slug = "pages-fixture",
  cap = maxPreviewSheets * photosPerSheet;
let workspace = "",
  roots = 0,
  webp: Buffer;

/** A private draft of `count` photos, each with its own published medium WebP file. */
async function draft(count: number) {
  const root = join(workspace, `root-${++roots}`),
    assets = join(root, ".trip-assets", slug),
    base = TripManifestSchema.parse(rawManifest),
    source = base.photos[0]!;
  await mkdir(assets, { recursive: true });
  await mkdir(join(root, "data/trips"), { recursive: true });
  const photos = Array.from({ length: count }, (_, index) => ({
    ...source,
    id: `p-${index}`,
    srcMedium: `/trip/generated/${slug}/p-${index}-medium.webp`,
  }));
  await Promise.all(photos.map(photo => writeFile(join(assets, `${photo.id}-medium.webp`), webp)));
  const manifest = { ...base, published: false, heroPhotoId: photos[0]!.id, photos };
  await writeFile(join(root, "data/trips", `${slug}.json`), JSON.stringify(manifest, null, 2));
  return { root, ids: photos.map(photo => photo.id) };
}

beforeAll(async () => {
  workspace = await createTempWorkspace("preview-pages");
  webp = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#3a6" } })
    .webp()
    .toBuffer();
});
afterAll(async () => {
  if (workspace) await removeTempWorkspace(workspace);
});

async function connect(root: string) {
  const server = createServer({ root }),
    client = new Client({ name: "test-client", version: "1.0.0" }),
    [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

// @verifies DES-MCP-PUBLISH, REQ-MCP-6
describe("BUI-2517 preview_draft pages past the 8-sheet cap", () => {
  it("REQ-MCP-6 names the next page, and that page holds the remaining photos", async () => {
    const { root, ids } = await draft(cap + photosPerSheet + 1);
    expect(await previewDraft(root, slug)).toMatchObject({ omittedPhotos: photosPerSheet + 1, nextPage: 2 });
    const last = await previewDraft(root, slug, 2);
    expect(last.sheets).toHaveLength(2);
    expect(last.photoIds).toEqual(ids);
    expect(last).not.toHaveProperty("omittedPhotos");
    expect(last).not.toHaveProperty("nextPage");
  }, 60_000);

  it("REQ-MCP-6 counts only the photos after a middle page", async () => {
    const { root } = await draft(cap * 2 + 1);
    const middle = await previewDraft(root, slug, 2);
    expect(middle.sheets).toHaveLength(maxPreviewSheets);
    expect(middle).toMatchObject({ omittedPhotos: 1, nextPage: 3 });
  }, 60_000);

  it("REQ-MCP-6 returns page 2 over MCP, names the paging in the description, and refuses a page that does not exist", async () => {
    const { root } = await draft(cap + 1),
      client = await connect(root);
    const tool = (await client.listTools()).tools.find(item => item.name === "preview_draft");
    expect(tool?.description).toContain(`${maxPreviewSheets} sheets`);
    expect(tool?.description).toContain("nextPage");
    const second = await client.callTool({ name: "preview_draft", arguments: { slug, page: 2 } });
    expect(second.isError).not.toBe(true);
    expect((second.content as Array<{ type: string }>).filter(item => item.type === "image")).toHaveLength(1);
    const beyond = await client.callTool({ name: "preview_draft", arguments: { slug, page: 3 } });
    expect(beyond.isError).toBe(true);
    expect((beyond.content as Array<{ text?: string }>)[0]?.text).toMatch(/2 preview pages; there is no page 3/);
  }, 60_000);
});
