import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MockAIProvider } from "@/lib/ai/provider";
import { createDraft, draftWithReasons } from "@/lib/automation/draft-tools";
import { createPhotoFolder, createTempWorkspace, removeTempWorkspace, repoRoot } from "../helpers/workspace";

let workspace = "";
afterEach(async () => {
  vi.restoreAllMocks();
  if (workspace) await removeTempWorkspace(workspace);
});

// @verifies DES-MCP-TOOLS, ARCH-MCP, REQ-MCP-4
it("BUI-2505 create_draft leaves the reasons record to the pipeline, and get_draft still gives every reason", async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  workspace = await createTempWorkspace("reasons-single-write");
  const root = join(workspace, "site"),
    folder = await createPhotoFolder(workspace, { count: 4, gps: false });
  await mkdir(root);
  const offline = {
    aiProvider: new MockAIProvider(),
    inferDestinations: async () => [],
    enrichDestination: async () => ({ introduction: "", facts: [], sources: [] }),
  };
  const { slug } = await createDraft(root, { folder, people: "include", locationPrivacy: "hidden" }, offline);
  const { photos } = await draftWithReasons(root, slug);
  expect(photos.length).toBeGreaterThan(0);
  for (const photo of photos) expect(photo.reason).toMatch(/^Selected:/);
  expect(await readFile(join(repoRoot, "lib/automation/draft-tools.ts"), "utf8")).not.toContain("writeFile");
}, 60_000);
