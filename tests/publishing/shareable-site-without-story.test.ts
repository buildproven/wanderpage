import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import rawManifest from "@/data/trip.demo.json";
import { TripManifestSchema } from "@/lib/schemas/trip";
import { replaceStaticOutput } from "@/lib/static-output";
import { createTempWorkspace, removeTempWorkspace } from "../helpers/workspace";

// With no published story the export's home page is the product page, which links to /demo and loads /trip/demo images.
const built: Record<string, string> = {
  "index.html": '<a href="/demo">Demo</a><img src="/trip/demo/coast-hero-large.webp">',
  "_next/static/app.js": "js",
  "studio.html": "<h1>Studio</h1>",
  "demo.html": "<h1>Demo</h1>",
  "trip/demo/coast-hero-large.webp": "demo",
};

async function writeBuilt(directory: string) {
  for (const [path, content] of Object.entries(built)) {
    await mkdir(join(directory, path, ".."), { recursive: true });
    await writeFile(join(directory, path), content);
  }
}

async function writeManifest(root: string, slug: string, published: boolean) {
  await mkdir(join(root, "data/trips"), { recursive: true });
  await writeFile(join(root, "data/trips", `${slug}.json`), JSON.stringify({ ...TripManifestSchema.parse(rawManifest), published }));
}

const present = (path: string) =>
  access(path).then(
    () => true,
    () => false
  );

// @verifies DES-PUB-EXPORT, ARCH-PUBLISH, REQ-PUB-08, REQ-PUB-10, SN-05, SN-08
describe("BUI-2415 REQ-PUB-08 no shareable site without a published story", () => {
  const workspaces: string[] = [];
  afterEach(async () => Promise.all(workspaces.splice(0).map(removeTempWorkspace)));

  async function workspace() {
    const root = await createTempWorkspace("shareable-site-without-story");
    workspaces.push(root);
    await writeBuilt(join(root, "built"));
    return root;
  }

  it("REQ-PUB-08: writes no out/site when no trip exists, and Studio still loads from out/", async () => {
    const root = await workspace();
    await replaceStaticOutput(root, join(root, "built"));
    expect(await present(join(root, "out/site"))).toBe(false);
    expect((await readdir(join(root, "out"))).sort()).toEqual(["_next", "demo.html", "index.html", "studio.html", "trip"]);
  });

  it("REQ-PUB-08: writes no out/site when every trip is a draft", async () => {
    const root = await workspace();
    await writeManifest(root, "oregon", false);
    await replaceStaticOutput(root, join(root, "built"));
    expect(await present(join(root, "out/site"))).toBe(false);
  });

  it("REQ-PUB-08: removes the out/site of an earlier export once the last story is unpublished", async () => {
    const root = await workspace();
    await writeManifest(root, "oregon", true);
    await replaceStaticOutput(root, join(root, "built"));
    expect(await present(join(root, "out/site/index.html"))).toBe(true);
    await writeManifest(root, "oregon", false);
    await replaceStaticOutput(root, join(root, "built"));
    expect(await present(join(root, "out/site"))).toBe(false);
  });

  it("REQ-PUB-08: ignores a manifest that does not parse", async () => {
    const root = await workspace();
    await mkdir(join(root, "data/trips"), { recursive: true });
    await writeFile(join(root, "data/trips/broken.json"), '{"published": true}');
    await replaceStaticOutput(root, join(root, "built"));
    expect(await present(join(root, "out/site"))).toBe(false);
  });
});
