import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MissingSiteError, deployAfterPrivacyScan } from "@/lib/publishing/privacy";
import { replaceStaticOutput } from "@/lib/static-output";
import { deploy } from "@/scripts/deploy";
import { createTempWorkspace, removeTempWorkspace } from "../helpers/workspace";

const workspaces: string[] = [];
afterEach(async () => Promise.all(workspaces.splice(0).map(removeTempWorkspace)));

/** A project whose export ran with no published story, so it has `out/` and no `out/site/`. */
async function exportWithoutStory() {
  const root = await createTempWorkspace("deploy-without-story");
  workspaces.push(root);
  const built = join(root, "built");
  await mkdir(built, { recursive: true });
  await writeFile(join(built, "index.html"), '<a href="/demo">Demo</a>');
  await replaceStaticOutput(root, built);
  return root;
}

// @verifies DES-PUB-PRIVACY, DES-CLI-TRIP, ARCH-PUBLISH, REQ-PRIV-1, REQ-PUB-08, SN-03, SN-05, SN-08
describe("BUI-2415 REQ-PUB-08 deploying with no published story", () => {
  it("REQ-PUB-08: the deploy command refuses with a next step and calls no deployer", async () => {
    const root = await exportWithoutStory(),
      site = join(root, "out/site"),
      run = vi.fn<(outputPath: string) => Promise<void>>(async () => {});
    const failure = deploy(site, run);
    await expect(failure).rejects.toBeInstanceOf(MissingSiteError);
    await expect(failure).rejects.toThrow(`${site} does not exist`);
    await expect(failure).rejects.toThrow(/Publish a story/);
    await expect(failure).rejects.not.toThrow(/ENOENT/);
    expect(run).not.toHaveBeenCalled();
  });

  it("REQ-PRIV-1: the deploy gate refuses a missing folder before any scan or deploy", async () => {
    const root = await exportWithoutStory(),
      deployer = vi.fn(async () => {});
    await expect(deployAfterPrivacyScan({ outputPath: join(root, "out/missing"), deploy: deployer, secrets: [] })).rejects.toBeInstanceOf(
      MissingSiteError
    );
    expect(deployer).not.toHaveBeenCalled();
  });

  it("REQ-PRIV-1: a path that is a file, not a folder, still fails with the scan's own error", async () => {
    const root = await exportWithoutStory(),
      deployer = vi.fn(async () => {});
    await expect(deployAfterPrivacyScan({ outputPath: join(root, "out/index.html"), deploy: deployer, secrets: [] })).rejects.toThrow(
      /ENOTDIR/
    );
    expect(deployer).not.toHaveBeenCalled();
  });
});
