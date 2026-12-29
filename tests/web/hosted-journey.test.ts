import { createHmac } from "node:crypto";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentDisclosureVersion } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import type { Story } from "@/lib/web/types";

// The real routes, service, workflow and pipeline on the in-memory store. Only the outside world is faked:
// the cookie jar, the workflow starter and Vercel Blob (a map of private objects).
const world = vi.hoisted(() => ({
  repository: undefined as unknown,
  cookie: undefined as string | undefined,
  started: [] as string[][],
  startFails: false,
  blobs: new Map<string, Buffer>(),
  blobDown: false,
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (world.cookie ? { value: world.cookie } : undefined) }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("workflow/api", () => ({
  start: async (_workflow: unknown, args: string[]) => {
    if (world.startFails) throw new Error("WORKFLOW queue unavailable");
    world.started.push(args);
    return { runId: "workflow-1" };
  },
}));
vi.mock("@/lib/web/neon-repository", () => ({ NeonStoryRepository: { fromEnvironment: () => world.repository } }));
vi.mock("@vercel/blob", () => ({
  get: async (path: string) => {
    if (world.blobDown) throw new Error("blob store unavailable");
    const bytes = world.blobs.get(path);
    return bytes ? { statusCode: 200, stream: new Response(new Uint8Array(bytes)).body, blob: { contentType: "image/webp" } } : null;
  },
  put: async (path: string, bytes: Buffer) => void world.blobs.set(path, bytes),
  del: async (paths: string | string[]) => {
    if (world.blobDown) throw new Error("blob store unavailable");
    for (const path of [paths].flat()) world.blobs.delete(path);
  },
  list: async ({ prefix }: { prefix: string }) => ({
    blobs: [...world.blobs.keys()].filter(path => path.startsWith(prefix)).map(url => ({ url })),
    hasMore: false,
  }),
}));

import { GET as cleanup } from "@/app/api/cron/source-cleanup/route";
import { GET as media } from "@/app/api/media/[storyId]/[filename]/route";
import { GET as listStories, POST as createStory } from "@/app/api/stories/route";
import { DELETE as deleteStory, GET as readStory, PATCH as editStory } from "@/app/api/stories/[storyId]/route";
import { POST as generate } from "@/app/api/stories/[storyId]/generate/route";
import { POST as publish } from "@/app/api/stories/[storyId]/publish/route";
import { POST as reserve } from "@/app/api/upload-reservations/route";
import { POST as upload } from "@/app/api/uploads/route";
import PrivateStoryPage from "@/app/stories/[storyId]/page";
import { clearStoryServiceForTests } from "@/lib/web/runtime";
import { processStoryWorkflow } from "@/workflows/process-story";

const site = "https://wanderpage.example",
  blobToken = ["vercel", "blob", "rw", "store", "fixture"].join("_"),
  consent = { termsVersion: currentDisclosureVersion, uploadConsentVersion: currentDisclosureVersion },
  details = { title: "Oregon Coast", peopleMode: "include", locationPrivacy: "hidden" };

let csrf = "",
  repository: MemoryStoryRepository;

beforeEach(() => {
  world.repository = repository = new MemoryStoryRepository();
  Object.assign(world, { cookie: undefined, started: [], startFails: false, blobDown: false });
  world.blobs.clear();
  csrf = "";
  clearStoryServiceForTests();
  vi.stubEnv("WANDERPAGE_SESSION_PEPPER", "session-pepper-fixture");
  vi.stubEnv("WANDERPAGE_ADMISSION_PEPPER", "admission-pepper-fixture");
  vi.stubEnv("WANDERPAGE_GENERATION_ENABLED", "true");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", blobToken);
  vi.stubEnv("CRON_SECRET", "cron-fixture");
  vi.stubEnv("OPENAI_API_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());

// @verifies DES-WEB-STORY, ARCH-WEB-STORY, DES-WEB-HTTP, DES-WEB-SESSION, SN-10
describe("hosted story, from first request to deletion", () => {
  // @verifies REQ-WEB-01, REQ-WEB-03, REQ-WEB-04, REQ-WEB-05, REQ-WEB-06, DES-WEB-UPLOAD, DES-WEB-PROCESS, DES-WEB-MEDIA, DES-WEB-UI
  it("creates, fills, generates, shows, edits, publishes, unpublishes and deletes a story", async () => {
    const id = await create();
    await addPhotos(id, 6);
    const waiting = await PrivateStoryPage({ params: Promise.resolve({ storyId: id }) });
    expect(JSON.stringify(waiting.props)).toContain('"storedPhotos":6');

    expect((await call(generate, `/api/stories/${id}/generate`, "POST", {}, id)).status).toBe(202);
    expect(world.started).toHaveLength(1);
    await processStoryWorkflow(world.started[0]![0]!, world.started[0]![1]!);
    const draft = (await repository.findStory(id))!;
    expect(draft.status).toBe("draft");
    expect(draft.manifest!.photos.length).toBeGreaterThan(0);
    expect(draft.manifest!.route).toEqual([]);
    // The originals are gone the moment the draft exists; only the page's own copies stay.
    expect([...world.blobs.keys()].filter(path => path.startsWith("sources/"))).toEqual([]);
    // A second delivery of the same job changes nothing.
    await processStoryWorkflow(world.started[0]![0]!, world.started[0]![1]!);
    expect((await repository.findStory(id))!.version).toBe(draft.version);

    const page = await PrivateStoryPage({ params: Promise.resolve({ storyId: id }) });
    expect(JSON.stringify(page.props)).toContain("Oregon Coast");
    const photo = draft.manifest!.photos[0]!.srcLarge.split("/").at(-1)!;
    const own = await picture(id, photo);
    expect(own.status).toBe(200);
    expect(own.headers.get("cache-control")).toBe("private, no-store");

    const edited = await call(editStory, `/api/stories/${id}`, "PATCH", { ...details, title: "The Coast", version: draft.version }, id);
    expect((await edited.json()).data.story.title).toBe("The Coast");
    const stale = await call(editStory, `/api/stories/${id}`, "PATCH", { ...details, version: draft.version }, id);
    expect(stale.status).toBe(409);

    const visitor = async () => {
      const mine = world.cookie;
      world.cookie = undefined;
      const response = await picture(id, photo);
      world.cookie = mine;
      return response;
    };
    expect((await visitor()).status).toBe(404); // a draft is private
    expect((await call(publish, `/api/stories/${id}/publish`, "POST", { action: "publish" }, id)).status).toBe(200);
    const open = await visitor();
    expect(open.status).toBe(200);
    expect(open.headers.get("cache-control")).toBe("public, max-age=600");
    expect((await call(publish, `/api/stories/${id}/publish`, "POST", { action: "unpublish" }, id)).status).toBe(200);
    expect((await visitor()).status).toBe(404);

    expect((await call(deleteStory, `/api/stories/${id}`, "DELETE", undefined, id)).status).toBe(204);
    expect(world.blobs.size).toBe(0);
    expect((await call(readStory, `/api/stories/${id}`, "GET", undefined, id)).status).toBe(404);
  }, 60_000);

  // @verifies REQ-WEB-01
  it("lists only this browser's stories and reuses its session for a second one", async () => {
    expect((await listStories()).status).toBe(401);
    expect((await call(readStory, "/api/stories/x", "GET", undefined, "x")).status).toBe(401);
    const first = await create(),
      cookie = world.cookie,
      second = await create();
    expect(world.cookie).toBe(cookie);
    const listed = await (await listStories()).json();
    expect(listed.data.stories.map((story: Story) => story.id).sort()).toEqual([first, second].sort());
    expect(listed.data.csrfToken).toBe(csrf);
    expect((await call(readStory, `/api/stories/${first}`, "GET", undefined, first)).status).toBe(200);
  });

  // @verifies REQ-WEB-10
  it("refuses another site, a wrong token, a form post, bad JSON and another person's story", async () => {
    expect(
      (await call(createStory, "/api/stories", "POST", { ...details, ...consent }, "", { origin: "https://evil.example" })).status
    ).toBe(403);
    expect((await call(createStory, "/api/stories", "POST", { ...details, ...consent }, "", { "content-type": "text/plain" })).status).toBe(
      400
    );
    expect((await createStory(new Request(`${site}/api/stories`, { method: "POST", headers: headers(), body: "{" }))).status).toBe(400);
    const id = await create(),
      owner = { cookie: world.cookie, csrf };
    for (const [route, path, method, body] of [
      [editStory, "", "PATCH", { ...details, version: 0 }],
      [deleteStory, "", "DELETE", undefined],
      [publish, "/publish", "POST", { action: "publish" }],
      [generate, "/generate", "POST", {}],
    ] as const) {
      const wrong = await call(route, `/api/stories/${id}${path}`, method, body, id, { "x-wanderpage-csrf": "wrong" });
      expect(wrong.status, `${method} ${path}`).toBe(403);
    }
    const reservation = { storyId: id, originalName: "a.jpg", contentType: "image/jpeg", byteSize: 10 };
    expect((await call(reserve, "/api/upload-reservations", "POST", reservation, "", { "x-wanderpage-csrf": "wrong" })).status).toBe(403);

    world.cookie = undefined;
    csrf = "";
    await create();
    expect((await call(readStory, `/api/stories/${id}`, "GET", undefined, id)).status).toBe(403);
    expect((await call(reserve, "/api/upload-reservations", "POST", reservation)).status).toBe(403);
    await expect(PrivateStoryPage({ params: Promise.resolve({ storyId: id }) })).rejects.toThrow("NEXT_NOT_FOUND");
    world.cookie = undefined;
    await expect(PrivateStoryPage({ params: Promise.resolve({ storyId: id }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect((await repository.findStory(id))!.status).toBe("uploading");
    Object.assign(world, { cookie: owner.cookie });
  });

  // @verifies REQ-WEB-09
  it("fails closed when it is switched off or not configured", async () => {
    vi.stubEnv("WANDERPAGE_GENERATION_ENABLED", "false");
    const off = await call(createStory, "/api/stories", "POST", { ...details, ...consent });
    expect(off.status).toBe(409);
    clearStoryServiceForTests();
    vi.stubEnv("WANDERPAGE_SESSION_PEPPER", "");
    const unset = await listStories();
    expect(unset.status).toBe(503);
    expect((await unset.json()).error.message).not.toContain("PEPPER");
  });

  // @verifies REQ-WEB-10
  it("stops one visitor from creating stories without limit", async () => {
    for (let n = 0; n < 3; n += 1) await create();
    const fourth = await call(createStory, "/api/stories", "POST", { ...details, ...consent });
    expect(fourth.status).toBe(409);
    expect((await fourth.json()).error.message).toMatch(/limit has been reached/);
  });
});

// @verifies DES-WEB-UPLOAD, ARCH-WEB-UPLOAD, REQ-WEB-03
describe("hosted uploads", () => {
  it("refuses a file that is not the image it claims to be, and removes it", async () => {
    const id = await create(),
      { path, payload } = await reservePhoto(id, 10);
    world.blobs.set(path, Buffer.from("not an image at all"));
    expect((await complete(path, payload)).status).toBe(500);
    expect(world.blobs.has(path)).toBe(false);
    expect((await repository.listUploads(id))[0]!.status).toBe("reserved");
  });

  it("only signs an upload for its own reservation, and none once generation started", async () => {
    const id = await create(),
      { path, payload } = await reservePhoto(id, 10);
    expect((await token("sources/elsewhere", payload)).status).toBe(403);
    expect((await token(path, payload, { "x-wanderpage-csrf": "wrong" })).status).toBe(403);
    expect((await token(path, payload)).status).toBe(200);
    await repository.saveStory({ ...(await repository.findStory(id))!, status: "failed" }, 0);
    expect((await token(path, payload)).status).toBe(409);
    expect((await complete(path, payload)).status).toBe(500);
    const late = { storyId: id, originalName: "b.jpg", contentType: "image/jpeg", byteSize: 10 };
    expect((await call(reserve, "/api/upload-reservations", "POST", late)).status).toBe(409);
  });

  it("says uploads are not configured rather than failing oddly", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    expect((await token("sources/x", "{}")).status).toBe(503);
  });

  it("holds a story to 60 photos and 500 MiB", async () => {
    const id = await create(),
      big = { storyId: id, originalName: "big.jpg", contentType: "image/jpeg", byteSize: 25 * 1024 * 1024 };
    for (let n = 0; n < 20; n += 1) expect((await call(reserve, "/api/upload-reservations", "POST", big)).status).toBe(201);
    const heavy = await call(reserve, "/api/upload-reservations", "POST", big);
    expect((await heavy.json()).error.message).toMatch(/500 MiB/);
    const second = await create(),
      blocked = await call(reserve, "/api/upload-reservations", "POST", { ...big, storyId: second, byteSize: 1 });
    expect((await blocked.json()).error.message).toMatch(/other active upload/);

    world.cookie = undefined;
    const other = await create(),
      row = (await repository.listUploads(id))[0]!;
    for (let n = 0; n < 60; n += 1)
      await repository.reserveUpload({ ...row, id: crypto.randomUUID(), storyId: other, byteSize: 1 }, { maxPhotos: 60, maxBytes: 1e9 });
    const many = await call(reserve, "/api/upload-reservations", "POST", { ...big, storyId: other, byteSize: 1 });
    expect((await many.json()).error.message).toMatch(/at most 60 photos/);
  });
});

// @verifies DES-WEB-PROCESS, ARCH-WEB-PROCESS, REQ-WEB-04
describe("hosted generation when something breaks", () => {
  it("needs six photos, starts once, and marks the story failed when the queue is down", async () => {
    const id = await create();
    await addPhotos(id, 5);
    expect((await call(generate, `/api/stories/${id}/generate`, "POST", {}, id)).status).toBe(400);
    await addPhotos(id, 1);
    world.startFails = true;
    expect((await call(generate, `/api/stories/${id}/generate`, "POST", {}, id)).status).toBe(503);
    expect((await repository.findStory(id))!.status).toBe("failed");
    world.startFails = false;
    expect((await call(generate, `/api/stories/${id}/generate`, "POST", {}, id)).status).toBe(202);
    expect((await call(generate, `/api/stories/${id}/generate`, "POST", {}, id)).status).toBe(409);
  });

  it("keeps the originals, removes half-made copies and says so plainly when a photo cannot be read", async () => {
    const id = await create();
    await addPhotos(id, 6);
    await call(generate, `/api/stories/${id}/generate`, "POST", {}, id);
    const [storyId, runId] = world.started[0]! as [string, string],
      broken = (await repository.listUploads(id))[0]!;
    world.blobs.delete(broken.blobPath);
    const before = await readdir(tmpdir());
    await expect(processStoryWorkflow(storyId, runId)).rejects.toThrow(/unavailable/);
    const run = (await repository.findRun(runId))!;
    expect(run).toMatchObject({ status: "failed", errorCode: "PROCESSING_FAILED" });
    expect(run.errorMessage).toMatch(/original photos remain private/);
    expect((await repository.findStory(id))!.status).toBe("failed");
    expect([...world.blobs.keys()].filter(path => path.startsWith("derivatives/"))).toEqual([]);
    expect([...world.blobs.keys()].filter(path => path.startsWith("sources/"))).toHaveLength(5);
    expect((await readdir(tmpdir())).filter(name => name.startsWith("wanderpage-web-") && !before.includes(name))).toEqual([]);
    // The dead run can't be claimed again.
    await expect(processStoryWorkflow(storyId, runId)).rejects.toThrow(/no longer eligible/);
  });
});

// @verifies DES-WEB-MEDIA, REQ-WEB-06
describe("hosted media", () => {
  it("serves nothing for odd names, unknown stories and photos that are not on the page", async () => {
    expect((await picture("nowhere", "../secret")).status).toBe(404);
    expect((await picture("nowhere", "a--b--c.webp")).status).toBe(404);
    const id = await create();
    expect((await picture(id, "a--b--c.webp")).status).toBe(404);
  });

  it("answers 503, not a stack trace, when the store is down", async () => {
    world.repository = {
      findStory: async () => {
        throw new Error("database password=hunter2 refused");
      },
    };
    const response = await picture("x", "a--b--c.webp");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("hunter2");
  });
});

// @verifies DES-WEB-CLEANUP, REQ-WEB-07
describe("scheduled clean-up", () => {
  const run = (authorization?: string) =>
    cleanup(new Request(`${site}/api/cron/source-cleanup`, { headers: authorization ? { authorization } : {} }));

  it("runs only with the cron secret", async () => {
    expect((await run()).status).toBe(401);
    expect((await run("Bearer wrong")).status).toBe(401);
    expect((await run("Bearer cron-fixturE")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await run("Bearer ")).status).toBe(401);
  });

  it("deletes originals a day after they were sent, and reports the ones it could not", async () => {
    const id = await create();
    await addPhotos(id, 2);
    const story = (await repository.findStory(id))!;
    await repository.saveStory({ ...story, sourceExpiresAt: new Date(Date.now() - 1000) }, story.version);
    world.blobDown = true;
    const failed = await run("Bearer cron-fixture");
    expect(failed.status).toBe(207);
    expect((await failed.json()).sources.value.failures).toHaveLength(2);
    expect(world.blobs.size).toBe(2);
    world.blobDown = false;
    const done = await run("Bearer cron-fixture");
    expect(done.status).toBe(200);
    expect((await done.json()).sources.value.deleted).toBe(2);
    expect(world.blobs.size).toBe(0);
  });

  it("carries on with the other jobs when one breaks", async () => {
    world.repository = new Proxy(repository, {
      get: (target, key) =>
        key === "listRunsForDerivativeCleanup"
          ? async () => {
              throw new Error("offline");
            }
          : typeof Reflect.get(target, key) === "function"
            ? (Reflect.get(target, key) as (...args: unknown[]) => unknown).bind(target)
            : Reflect.get(target, key),
    });
    const response = await run("Bearer cron-fixture"),
      body = await response.json();
    expect(response.status).toBe(207);
    expect(body).toMatchObject({ sources: { ok: true }, derivatives: { ok: false, error: "offline" }, stories: { ok: true } });
  });
});

function headers(extra: Record<string, string> = {}) {
  return {
    origin: site,
    "content-type": "application/json",
    "x-forwarded-for": "203.0.113.7",
    "x-wanderpage-csrf": csrf,
    ...extra,
  };
}

type Route = (request: Request, context: { params: Promise<{ storyId: string }> }) => Promise<Response>;

function call(route: unknown, path: string, method: string, body?: unknown, storyId = "", extra: Record<string, string> = {}) {
  const request = new Request(`${site}${path}`, {
    method,
    headers: headers(extra),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (route as Route)(request, { params: Promise.resolve({ storyId }) });
}

async function create() {
  const response = await call(createStory, "/api/stories", "POST", { ...details, ...consent });
  expect(response.status).toBe(201);
  const cookie = response.headers.get("set-cookie");
  if (cookie) {
    expect(cookie).toMatch(/HttpOnly/i);
    world.cookie = /wanderpage_owner=([^;]+)/.exec(cookie)![1];
  }
  const { data } = await response.json();
  csrf = data.csrfToken;
  return data.story.id as string;
}

async function reservePhoto(storyId: string, byteSize: number) {
  const response = await call(reserve, "/api/upload-reservations", "POST", {
    storyId,
    originalName: "photo.jpg",
    contentType: "image/jpeg",
    byteSize,
  });
  expect(response.status).toBe(201);
  const { data } = await response.json();
  return { path: data.upload.blobPath as string, payload: data.uploadPayload as string };
}

function token(pathname: string, clientPayload: string, extra: Record<string, string> = {}) {
  const body = {
    type: "blob.generate-client-token",
    payload: { pathname, clientPayload, multipart: false, callbackUrl: `${site}/api/uploads` },
  };
  return call(upload, "/api/uploads", "POST", body, "", extra);
}

function complete(pathname: string, tokenPayload: string) {
  const body = { type: "blob.upload-completed", payload: { blob: { pathname, contentType: "image/jpeg" }, tokenPayload } },
    signature = createHmac("sha256", blobToken).update(JSON.stringify(body)).digest("hex");
  return call(upload, "/api/uploads", "POST", body, "", { "x-vercel-signature": signature });
}

let seed = 0;
async function addPhotos(storyId: string, count: number) {
  for (let n = 0; n < count; n += 1) {
    seed += 1;
    const noise = Buffer.from(Array.from({ length: 24 * 16 * 3 }, (_, i) => (i * 37 * seed + seed * 91 + ((i * seed) % 13) * 17) % 256)),
      bytes = await sharp(noise, { raw: { width: 24, height: 16, channels: 3 } })
        .resize(1200, 800, { kernel: "nearest" })
        .jpeg()
        .toBuffer(),
      { path, payload } = await reservePhoto(storyId, bytes.length);
    expect((await token(path, payload)).status).toBe(200);
    world.blobs.set(path, bytes);
    expect((await complete(path, payload)).status).toBe(200);
  }
}

function picture(storyId: string, filename: string) {
  return media(new Request(`${site}/api/media/${storyId}/${filename}`), { params: Promise.resolve({ storyId, filename }) });
}
