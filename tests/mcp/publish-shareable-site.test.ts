import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MockAIProvider } from "@/lib/ai/provider";
import { createDraft } from "@/lib/automation/draft-tools";
import { readDraft } from "@/lib/automation/local";
import { publishSite } from "@/lib/automation/publish-tools";
import { shareableSiteFolder } from "@/lib/static-output";
import { createPhotoFolder, createTempWorkspace, removeTempWorkspace } from "../helpers/workspace";

let workspace = "",
  photos = "",
  sites = 0;
const offline = {
  aiProvider: new MockAIProvider(),
  inferDestinations: async () => [],
  enrichDestination: async () => ({ introduction: "", facts: [], sources: [] }),
};

/** A build like the real export: Studio and the demo stay in `out/`, the shareable copy without them goes to `out/site/`. */
const build = (site: boolean) => async (root: string) => {
  await mkdir(join(root, "out"), { recursive: true });
  await writeFile(join(root, "out/index.html"), "<p>Clean</p>");
  await writeFile(join(root, "out/studio.html"), "<p>/Users/alice/Pictures/IMG_1.jpg</p>");
  if (!site) return;
  await mkdir(join(root, "out", shareableSiteFolder), { recursive: true });
  await writeFile(join(root, "out", shareableSiteFolder, "index.html"), "<p>Clean</p>");
};

async function draft() {
  const root = join(workspace, `site-${++sites}`);
  await mkdir(root, { recursive: true });
  const { slug } = await createDraft(root, { folder: photos, people: "include", locationPrivacy: "hidden" }, offline);
  return { root, slug };
}

beforeAll(async () => {
  workspace = await createTempWorkspace("mcp-shareable");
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
describe("BUI-2458 publish_site uses only the shareable site out/site", () => {
  // @verifies REQ-MCP-7
  it("REQ-MCP-7: scans, deploys and returns out/site, not the Studio and demo pages in out/", async () => {
    const { root, slug } = await draft(),
      deploy = vi.fn(async () => undefined);
    const result = await publishSite(root, slug, { buildSite: build(true), deploy });
    const site = join(root, "out", shareableSiteFolder);
    expect(result.outputPath).toBe(site);
    expect(result.privacy).toEqual({ passed: true, scannedFiles: 1, findings: [] });
    expect(deploy).toHaveBeenCalledExactlyOnceWith(site);
    expect((await readDraft(root, slug)).published).toBe(true);
    expect(await readFile(join(site, "index.html"), "utf8")).toBe("<p>Clean</p>");
  }, 120_000);

  // @verifies REQ-MCP-7
  it("REQ-MCP-7: fails, deploys nothing, and puts the draft back when the build writes no out/site", async () => {
    const { root, slug } = await draft(),
      deploy = vi.fn(async () => undefined);
    await expect(publishSite(root, slug, { buildSite: build(false), deploy })).rejects.toThrow(/out[/\\]site/);
    expect(deploy).not.toHaveBeenCalled();
    expect((await readDraft(root, slug)).published).toBe(false);
  }, 120_000);
});
