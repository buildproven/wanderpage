import { copyFile, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  LocalCommandError,
  assertPrivatePath,
  error,
  exitCode,
  inspectPhotos,
  publishDraft,
  readDraft,
  result,
  validateDraft,
  workspace,
} from "@/lib/automation/local";
import { createPhotoFolder, createTempWorkspace, removeTempWorkspace, repoRoot } from "../helpers/workspace";

const slug = "fixture-trip";
let base = "",
  root = "",
  count = 0;

const manifestFile = () => join(root, "data/trips", `${slug}.json`);
const assets = () => join(root, ".trip-assets", slug);
const fails = (code: LocalCommandError["code"], message: RegExp) =>
  expect.objectContaining({ code, message: expect.stringMatching(message) });

beforeAll(async () => {
  base = await createTempWorkspace("local-safety");
});
afterAll(async () => {
  if (base) await removeTempWorkspace(base);
});
beforeEach(async () => {
  root = join(base, `site-${++count}`);
  await mkdir(join(root, "data/trips"), { recursive: true });
  await mkdir(join(assets(), "thumbs"), { recursive: true });
  const demo = JSON.parse(await readFile(join(repoRoot, "data/trip.demo.json"), "utf8"));
  await writeFile(manifestFile(), JSON.stringify({ ...demo, title: "Fixture Trip", published: false }));
  for (const file of ["photo.webp", "thumbs/photo.webp"])
    await copyFile(join(repoRoot, "public/trip/demo/coast-hero-thumb.webp"), join(assets(), file));
});

// @verifies DES-CLI-AGENT, ARCH-AGENT, REQ-CLI-04
describe("the local commands stay inside the workspace", () => {
  it("refuses a draft that is a symbolic link to a file elsewhere", async () => {
    const outside = join(base, `outside-${count}.json`);
    await copyFile(manifestFile(), outside);
    await rm(manifestFile());
    await symlink(outside, manifestFile());
    await expect(readDraft(root, slug)).rejects.toEqual(fails("VALIDATION_FAILED", /symbolic links/i));
  });

  it("refuses a draft reached through a linked folder that leaves the workspace", async () => {
    const elsewhere = join(base, `elsewhere-${count}`);
    await mkdir(elsewhere);
    await copyFile(manifestFile(), join(elsewhere, `${slug}.json`));
    await symlink(elsewhere, join(root, "linked"));
    await expect(assertPrivatePath(root, `linked/${slug}.json`)).rejects.toEqual(fails("VALIDATION_FAILED", /escapes the workspace/));
  });

  it("refuses a path that climbs out of the workspace, even when nothing is there", async () => {
    await expect(assertPrivatePath(root, "../missing.json")).rejects.toEqual(fails("INVALID_ARGUMENT", /escapes the workspace/));
  });

  it("refuses a symbolic link at any depth of the draft's photos", async () => {
    await symlink(join(repoRoot, "package.json"), join(assets(), "thumbs/link.txt"));
    await expect(validateDraft(root, slug)).rejects.toEqual(fails("VALIDATION_FAILED", /symbolic links/i));
  });

  it("names the missing draft or photo folder", async () => {
    await expect(readDraft(root, "no-such-trip")).rejects.toEqual(fails("NOT_FOUND", /no-such-trip/));
    await rm(assets(), { recursive: true });
    await expect(validateDraft(root, slug)).rejects.toEqual(fails("NOT_FOUND", new RegExp(slug)));
  });

  it("accepts a real folder as the workspace, and neither a file nor a missing folder", async () => {
    expect(await workspace(root)).toBe(root);
    expect(await workspace()).toBe(process.cwd());
    await expect(workspace(manifestFile())).rejects.toEqual(fails("NOT_FOUND", /Workspace not found/));
    await expect(workspace(join(root, "nowhere"))).rejects.toEqual(fails("NOT_FOUND", /nowhere/));
  });
});

// @verifies DES-CLI-AGENT, ARCH-AGENT, REQ-CLI-05
describe("a draft that would leak private data is never published", () => {
  it.each([
    ["a photo that still holds camera data", async () => writeFile(join(assets(), "raw.jpg"), await photoWithExif())],
    ["a home folder path", async () => writeFile(join(assets(), "notes.txt"), "from /Users/alice/Pictures")],
  ])("refuses %s and leaves the draft unpublished", async (_name, leak) => {
    await leak();
    const before = await readFile(manifestFile(), "utf8");
    await expect(publishDraft(root, slug, true)).rejects.toEqual(fails("VALIDATION_FAILED", /Privacy validation failed/));
    expect(await readFile(manifestFile(), "utf8")).toBe(before);
  });

  it("changes the photo digest when a nested photo changes, and only then", async () => {
    const first = await validateDraft(root, slug);
    expect((await validateDraft(root, slug)).assetTreeDigest).toBe(first.assetTreeDigest);
    await copyFile(join(repoRoot, "public/trip/demo/cabin-thumb.webp"), join(assets(), "thumbs/photo.webp"));
    const second = await validateDraft(root, slug);
    expect(second.assetTreeDigest).not.toBe(first.assetTreeDigest);
    expect(second.manifestDigest).toBe(first.manifestDigest);
  });
});

// @verifies DES-CLI-AGENT, ARCH-AGENT, REQ-CLI-03
describe("what an agent reads back", () => {
  it("counts photos with a place and a date, and counts an unreadable photo as having neither", async () => {
    const folder = await createPhotoFolder(root, { count: 2 });
    const whole = await inspectPhotos(folder);
    expect(whole).toMatchObject({ input: folder, hasGps: true, hasDates: true });
    await writeFile(join(folder, "broken.jpg"), "not a photo");
    expect(await inspectPhotos(folder)).toEqual({ ...whole, supportedPhotos: whole.supportedPhotos + 1 });
  });

  it("says that photos without GPS have none, and that a missing folder was not found", async () => {
    const folder = await createPhotoFolder(root, { count: 2, gps: false });
    expect(await inspectPhotos(folder)).toMatchObject({ photosWithGps: 0, hasGps: false, hasDates: true });
    await expect(inspectPhotos(join(root, "nowhere"))).rejects.toEqual(fails("NOT_FOUND", /Photo folder not found/));
    await expect(inspectPhotos(manifestFile())).rejects.toEqual(fails("NOT_FOUND", /Photo folder not found/));
  });

  it("gives each kind of failure its own exit code", () => {
    expect(exitCode(new LocalCommandError("INVALID_ARGUMENT", "x"))).toBe(2);
    expect(exitCode(new LocalCommandError("VALIDATION_FAILED", "x"))).toBe(3);
    expect(exitCode(new LocalCommandError("NOT_FOUND", "x"))).toBe(4);
    expect(exitCode(new Error("x"))).toBe(10);
  });

  it("wraps success and any kind of failure in the same versioned contract", () => {
    const shared = { contractVersion: "wanderpage/v1", operation: "show" };
    expect(result("show", { slug }, { changed: false })).toEqual({
      ...shared,
      ok: true,
      data: { slug },
      receipt: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), changed: false },
    });
    expect(error("show", new LocalCommandError("NOT_FOUND", "gone"))).toEqual({
      ...shared,
      ok: false,
      error: { code: "NOT_FOUND", message: "gone" },
    });
    expect(error("show", new Error("disk full")).error).toEqual({ code: "VALIDATION_FAILED", message: "disk full" });
    expect(error("show", "plain text").error).toEqual({ code: "VALIDATION_FAILED", message: "plain text" });
  });
});

const photoWithExif = () =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } })
    .withExif({ IFD0: { Model: "Test Camera" } })
    .jpeg()
    .toBuffer();
