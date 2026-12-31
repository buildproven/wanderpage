import { EventEmitter } from "node:events";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TripManifestSchema, type TripManifest } from "@/lib/schemas/trip";
import { createStudioServer, type StudioRunner } from "@/lib/studio/server";
import type { StudioJob } from "@/lib/studio/types";
import { createTempWorkspace, removeTempWorkspace, repoRoot } from "../helpers/workspace";

// The site build and the photo pipeline have their own tests and take minutes; here they are the edge of the server. The privacy scan,
// the trip files and the images are real.
const edge = vi.hoisted(() => ({ build: vi.fn(), runTrip: vi.fn(), execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("@/lib/static-export-run", () => ({ runStaticExport: edge.build }));
vi.mock("@/lib/pipeline/run", () => ({ runTrip: edge.runTrip }));
vi.mock("node:child_process", async original => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: edge.execFile,
  spawn: edge.spawn,
}));

let workspace = "",
  base = "",
  demo: TripManifest,
  studio: ReturnType<typeof createStudioServer>;
const realPlatform = process.platform;

const tripFile = () => join(workspace, "data/trips/coast.json"),
  page = () => join(workspace, "out/index.html"),
  onDisk = async () => JSON.parse(await readFile(tripFile(), "utf8")) as TripManifest;

async function start(runner?: StudioRunner) {
  studio = createStudioServer({ port: 0, root: workspace, runner });
  base = (await studio.start()).replace(/\/studio$/, "");
}
async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { Origin: base },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let value: { error?: string; manifest?: TripManifest; path?: string; id?: string } = {};
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    // A page or an image, not JSON: `text` has it.
  }
  // The HTTP status goes last: a job body has a `status` of its own.
  return { ...value, type: response.headers.get("content-type"), text, status: response.status };
}
/** fetch() cannot send these: a raw path that is not normalized first, or a false Host header. */
function raw(path: string, headers: Record<string, string> = {}) {
  const { port } = new URL(base);
  return new Promise<{ status?: number; text: string }>((resolve, reject) => {
    httpRequest({ host: "127.0.0.1", port, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, response => {
      let text = "";
      response.on("data", chunk => (text += String(chunk)));
      response.on("end", () => resolve({ status: response.statusCode, text }));
    })
      .on("error", reject)
      .end();
  });
}
async function settled(id: string) {
  let job: StudioJob | undefined;
  await expect
    .poll(async () => {
      job = JSON.parse((await call("GET", `/api/jobs/${id}`)).text) as StudioJob;
      return job.status;
    })
    .toMatch(/complete|failed/);
  return job!;
}
const order = (changes: object = {}) => ({ input: workspace, people: "include", maxPhotos: 36, privacy: "approximate", ...changes });

beforeEach(async () => {
  workspace = await createTempWorkspace("studio-publishing");
  await mkdir(join(workspace, "out/trip"), { recursive: true });
  await mkdir(join(workspace, "data/trips"), { recursive: true });
  await mkdir(join(workspace, ".trip-assets/coast"), { recursive: true });
  await writeFile(join(workspace, ".trip-assets/coast/dawn-thumb.webp"), "image");
  await writeFile(page(), "<h1>Home</h1>");
  demo = TripManifestSchema.parse(JSON.parse(await readFile(join(repoRoot, "data/trip.demo.json"), "utf8")));
  await writeFile(tripFile(), JSON.stringify({ ...demo, published: false }));
  for (const mock of Object.values(edge)) mock.mockReset();
  edge.build.mockResolvedValue(undefined);
});
afterEach(async () => {
  Object.defineProperty(process, "platform", { value: realPlatform });
  vi.unstubAllEnvs();
  await studio.stop();
  await removeTempWorkspace(workspace);
});

// @verifies DES-STUDIO-SERVER, ARCH-STUDIO, REQ-UI-03
describe("Studio server: publish, unpublish and delete", () => {
  it("publishes a trip with its images, rebuilds the site, and reports the privacy check", async () => {
    await start();
    const reply = await call("POST", "/api/trips/coast/publish");
    expect(reply.status).toBe(200);
    expect(reply.manifest?.published).toBe(true);
    expect(JSON.parse(reply.text)).toMatchObject({
      review: { privacy: { passed: true, exportedFiles: 1 }, sourceCount: demo.sources.length },
    });
    expect((await onDisk()).published).toBe(true);
    expect(await readdir(join(workspace, "public/trip/generated/coast"))).toEqual(["dawn-thumb.webp"]);
    expect(edge.build).toHaveBeenCalledTimes(1);
  });

  it("unpublishes a trip and takes its images off the site", async () => {
    await start();
    await call("POST", "/api/trips/coast/publish");
    expect((await call("POST", "/api/trips/coast/unpublish")).manifest?.published).toBe(false);
    expect((await onDisk()).published).toBe(false);
    expect(await readdir(join(workspace, "public/trip/generated"))).toEqual([]);
  });

  it("keeps the trip a draft when the privacy check finds a secret in the built site", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-value-not-a-key");
    await start();
    // The first build leaks; the build that puts the draft back does not.
    edge.build
      .mockImplementationOnce(() => writeFile(page(), "leaked test-value-not-a-key"))
      .mockImplementationOnce(() => writeFile(page(), "<h1>Home</h1>"));
    const reply = await call("POST", "/api/trips/coast/publish");
    expect(reply.status).toBe(400);
    expect(reply.error).toContain("Privacy validation failed");
    expect(reply.error).toContain("contains a configured secret");
    expect(reply.text).not.toContain("test-value-not-a-key");
    expect((await onDisk()).published).toBe(false);
    expect(await readdir(join(workspace, "public/trip/generated"))).toEqual([]);
    expect(edge.build).toHaveBeenCalledTimes(2);
  });

  it("reports both failures when the site cannot be put back either", async () => {
    await start();
    edge.build.mockRejectedValueOnce(new Error("first build broke")).mockRejectedValueOnce(new Error("second build broke"));
    const reply = await call("POST", "/api/trips/coast/publish");
    expect(reply.error).toBe("first build broke; additionally, restoring the static site failed: second build broke");
    expect((await onDisk()).published).toBe(false);
  });

  it("deletes the trip and its private images", async () => {
    await start();
    expect((await call("DELETE", "/api/trips/coast")).status).toBe(200);
    expect((await call("GET", "/api/trips/coast")).status).toBe(404);
    expect(await readdir(join(workspace, ".trip-assets"))).toEqual([]);
  });

  it("puts a trip back, images included, when the site cannot be rebuilt without it", async () => {
    await start();
    edge.build.mockRejectedValueOnce(new Error("build broke"));
    expect(await call("DELETE", "/api/trips/coast")).toMatchObject({ status: 400, error: "build broke" });
    expect((await onDisk()).title).toBe(demo.title);
    expect(await readdir(join(workspace, ".trip-assets/coast"))).toEqual(["dawn-thumb.webp"]);
  });

  it("refuses to edit a published trip, or one that does not exist", async () => {
    await start();
    await call("POST", "/api/trips/coast/publish");
    expect(await call("PATCH", "/api/trips/coast", { manifest: demo })).toMatchObject({
      status: 400,
      error: "Unpublish this trip before editing its draft.",
    });
    expect((await call("PATCH", "/api/trips/nowhere", { manifest: demo })).status).toBe(404);
    expect((await call("GET", "/api/trips/nowhere")).status).toBe(404);
    expect(await call("POST", "/api/trips/nowhere/publish")).toMatchObject({ status: 400, error: "Trip not found." });
    expect(await call("DELETE", "/api/trips/nowhere")).toMatchObject({ status: 400, error: "Trip not found." });
  });

  it("leaves the draft alone when an edit is not valid, not JSON, or too large", async () => {
    await start();
    const before = await readFile(tripFile(), "utf8");
    expect((await call("PATCH", "/api/trips/coast", { manifest: { ...demo, photos: [] } })).status).toBe(400);
    expect((await call("PATCH", "/api/trips/coast", "{not json")).status).toBe(400);
    expect(await call("PATCH", "/api/trips/coast", "x".repeat(70_000))).toMatchObject({ status: 400, error: "Request is too large." });
    expect(await readFile(tripFile(), "utf8")).toBe(before);
  });
});

// @verifies DES-STUDIO-SERVER, ARCH-STUDIO, REQ-UI-02
describe("Studio server: jobs", () => {
  it("runs the pipeline, builds and checks the site, and returns what was left out", async () => {
    await mkdir(join(workspace, ".trip-output"), { recursive: true });
    const selection = { selected: ["p-dawn-1"], rejected: [{ id: "x1", reason: "blurred" }], reasons: {} };
    await writeFile(join(workspace, ".trip-output/selection.json"), JSON.stringify(selection));
    edge.runTrip.mockImplementation(async (_options, { onProgress }) => {
      onProgress({ stage: "analyze", progress: 50, message: "Analyzing" });
      return { path: "/trips/coast", summary: { duplicatesRemoved: 1 }, manifest: demo };
    });
    await start();
    const { id } = await call("POST", "/api/jobs", order({ title: "Coast" })),
      job = await settled(id!);
    expect(job).toMatchObject({
      status: "complete",
      progress: { progress: 100, message: "Your trip page is ready" },
      result: { path: "/trips/coast", summary: { duplicatesRemoved: 1 }, selection, review: { privacy: { passed: true } } },
    });
    expect(edge.runTrip.mock.calls[0]?.[0]).toMatchObject({ input: workspace, title: "Coast", dryRun: false, demo: false });
    expect(edge.build).toHaveBeenCalledWith(workspace);
  });

  it("keeps the reason a job failed, and lets the next one start", async () => {
    await start(async (_request, onProgress) => {
      onProgress("analyze", 40, "Analyzing");
      throw new Error("No photos could be read.");
    });
    const { id } = await call("POST", "/api/jobs", order());
    expect(await settled(id!)).toMatchObject({ status: "failed", error: "No photos could be read.", progress: { progress: 40 } });
    expect((await call("POST", "/api/jobs", order())).status).toBe(202);
  });

  it("refuses a file, a missing folder and a wrong photo count, and names the problem", async () => {
    await start();
    expect(await call("POST", "/api/jobs", order({ input: page() }))).toMatchObject({
      status: 400,
      error: "The selected path is not a folder.",
    });
    expect((await call("POST", "/api/jobs", order({ input: join(workspace, "gone") }))).error).toContain("ENOENT");
    expect((await call("POST", "/api/jobs", order({ maxPhotos: 500 }))).status).toBe(400);
    expect(edge.runTrip).not.toHaveBeenCalled();
  });

  it("forgets the oldest finished job after five, and says an unknown job is not found", async () => {
    await start(async () => {
      throw new Error("stop");
    });
    const ids: string[] = [];
    for (let index = 0; index < 6; index++) {
      const { id } = await call("POST", "/api/jobs", order());
      await settled(id!);
      ids.push(id!);
    }
    expect(await call("GET", `/api/jobs/${ids[0]}`)).toMatchObject({ status: 404, error: "Job not found." });
    expect((await call("GET", `/api/jobs/${ids[5]}`)).status).toBe(200);
  });
});

// @verifies DES-STUDIO-SERVER, ARCH-STUDIO, REQ-UI-01, SN-03
describe("Studio server: files and the local machine", () => {
  it("serves project output with its type, and nothing for what is not there", async () => {
    await mkdir(join(workspace, ".trip-output/reports/coast"), { recursive: true });
    await writeFile(join(workspace, ".trip-output/reports/coast/index.html"), "<h1>Report</h1>");
    await writeFile(join(workspace, "out/data.bin"), "x");
    await start();
    expect(await call("GET", "/")).toMatchObject({ status: 200, type: "text/html; charset=utf-8", text: "<h1>Home</h1>" });
    expect(await call("HEAD", "/")).toMatchObject({ status: 200, text: "" });
    expect(await call("GET", "/data.bin")).toMatchObject({ status: 200, type: "application/octet-stream" });
    expect(await call("GET", "/report/coast")).toMatchObject({ status: 200, text: "<h1>Report</h1>" });
    expect(await call("GET", "/api/trips/coast/assets/dawn-thumb.webp")).toMatchObject({ status: 200, type: "image/webp" });
    expect((await call("GET", "/api/trips/coast/assets/dusk-thumb.webp")).status).toBe(404);
    expect((await call("GET", "/missing")).status).toBe(404);
    expect(await call("POST", "/api/unknown")).toMatchObject({ status: 404, error: "Not found." });
  });

  it("never serves a file outside the site folder", async () => {
    await writeFile(join(workspace, ".env.local"), "PRIVATE=1");
    await start();
    // Encoded slashes pass the URL parser, so only the server's own check stops this one.
    const reply = await raw("/..%2f.env.local");
    expect(reply.status).toBe(403);
    expect(reply.text).not.toContain("PRIVATE");
  });

  it("refuses a request sent to another host name, which is how a web page would reach a local server", async () => {
    await start();
    expect((await raw("/api/status", { Host: "attacker.example" })).status).toBe(403);
    const { port } = new URL(base);
    expect((await raw("/api/status", { Host: `localhost:${port}`, Origin: `http://localhost:${port}` })).status).toBe(200);
  });

  it("serves the last whole site while a build is replacing the files", async () => {
    let release!: () => void;
    await start(async (_request, onProgress) => {
      onProgress("build", 91, "Building");
      await new Promise<void>(done => (release = done));
      throw new Error("stop");
    });
    const { id } = await call("POST", "/api/jobs", order());
    await writeFile(page(), "half written");
    await writeFile(join(workspace, "out/new.html"), "half written");
    expect((await call("GET", "/")).text).toBe("<h1>Home</h1>");
    expect((await call("GET", "/new")).status).toBe(404);
    expect(JSON.parse((await call("GET", "/api/status")).text)).toMatchObject({ activeJobId: id });
    release();
    await settled(id!);
  });

  it.each([
    ["darwin", "osascript", "/photos/coast/\n"],
    ["linux", "zenity", "/photos/coast\n"],
  ])("opens the folder picker of %s and returns a clean path", async (platform, tool, stdout) => {
    edge.execFile.mockImplementation((_file, _args, done: (error: null, output: { stdout: string }) => void) => done(null, { stdout }));
    await start();
    Object.defineProperty(process, "platform", { value: platform });
    expect(await call("POST", "/api/folders/pick")).toMatchObject({ status: 200, path: "/photos/coast" });
    expect(edge.execFile.mock.calls[0]?.[0]).toBe(tool);
  });

  it("says why no folder was picked", async () => {
    edge.execFile.mockImplementation((_file, _args, done: (error: Error) => void) => done(new Error("User canceled.")));
    await start();
    Object.defineProperty(process, "platform", { value: "darwin" });
    expect(await call("POST", "/api/folders/pick")).toMatchObject({ status: 400, error: "User canceled." });
    Object.defineProperty(process, "platform", { value: "win32" });
    expect((await call("POST", "/api/folders/pick")).error).toContain("Paste the absolute folder path instead.");
  });

  it.each([
    ["darwin", "open"],
    ["linux", "xdg-open"],
    ["win32", "cmd"],
  ])("opens the Studio page in the browser on %s, without holding the server open", async (platform, command) => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    edge.spawn.mockReturnValue(child);
    await start();
    Object.defineProperty(process, "platform", { value: platform });
    studio.open();
    expect(edge.spawn.mock.calls[0]?.[0]).toBe(command);
    expect(edge.spawn.mock.calls[0]?.[1]).toContain(`${base}/studio`);
    expect(child.unref).toHaveBeenCalled();
  });
});
