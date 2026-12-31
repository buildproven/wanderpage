/** @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Studio from "@/components/Studio";
import { TripManifestSchema, type TripManifest } from "@/lib/schemas/trip";
import type { StudioJob, StudioStatus } from "@/lib/studio/types";
import { deferred, renderScreen, type Screen } from "../helpers/render";

// The screen is under test, not its animation or image loader: both render as the plain elements they end up as.
vi.mock("motion/react", () => {
  const plain = (tag: string) =>
    function Plain({ children, className }: { children?: ReactNode; className?: string }) {
      return createElement(tag, { className }, children);
    };
  return { AnimatePresence: ({ children }: { children: ReactNode }) => children, motion: { div: plain("div"), i: plain("i") } };
});
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => createElement("img", { src, alt }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children),
}));

const demo = TripManifestSchema.parse(JSON.parse(readFileSync(join(process.cwd(), "data/trip.demo.json"), "utf8")));
const draftTrip: TripManifest = { ...demo, published: false };
const [first, second, third] = draftTrip.photos as [TripManifest["photos"][0], TripManifest["photos"][0], TripManifest["photos"][0]];
const status: StudioStatus = { ready: true, openaiConfigured: true, platform: "darwin", projectPath: "/work/wanderpage" };

type Reply = { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;
let replies: Record<string, Reply | Reply[]>, sent: Array<{ call: string; body?: unknown }>, screen: Screen | undefined;

function job(changes: Partial<StudioJob> = {}): StudioJob {
  return {
    id: "a1",
    status: "running",
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    request: { input: "/photos/coast", people: "include", maxPhotos: 36, privacy: "approximate" },
    progress: { stage: "analyze", progress: 52, message: "Reading the light", at: "2026-12-31T00:00:00.000Z" },
    ...changes,
  };
}
function finished(changes: Partial<NonNullable<StudioJob["result"]>> = {}) {
  return job({
    status: "complete",
    result: {
      path: "/trips/pacific-line",
      summary: { duplicatesRemoved: 3 },
      manifest: draftTrip,
      selection: { selected: draftTrip.photos.map(photo => photo.id), rejected: [{ id: "x1" }, { id: "x2" }], reasons: {} },
      ...changes,
    },
  });
}
async function open() {
  screen = await renderScreen(<Studio />);
  return screen;
}
async function openDraft() {
  const studio = await open();
  await studio.click(studio.button(draftTrip.title));
  return studio;
}
/** The manifest in the last PATCH: what the Studio asked its server to save. */
function savedManifest() {
  const patch = sent.filter(item => item.call.startsWith("PATCH")).at(-1);
  return (patch?.body as { manifest: TripManifest }).manifest;
}
async function save(studio: Screen) {
  await studio.click(studio.button("Save draft"));
  return savedManifest();
}
function frame(studio: Screen, alt: string) {
  return studio.field(`Caption for ${alt}`).closest("article")!;
}

beforeEach(() => {
  sent = [];
  replies = {
    "GET /api/status": { body: status },
    "GET /api/trips": { body: { trips: [{ slug: "pacific-line", manifest: draftTrip }] } },
    "GET /api/trips/pacific-line": { body: { manifest: draftTrip } },
  };
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${path}`,
      body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    sent.push({ call, ...(body === undefined ? {} : { body }) });
    const planned = replies[call],
      reply = await (Array.isArray(planned) ? (planned.length > 1 ? planned.shift() : planned[0]) : planned);
    // A save that has no planned reply answers as the real server does: with the manifest it was sent.
    if (!reply && call.startsWith("PATCH")) return new Response(JSON.stringify(body), { status: 200 });
    if (!reply) throw new Error(`Unexpected request: ${call}`);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
});
afterEach(async () => {
  await screen?.close();
  screen = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// @verifies DES-STUDIO-UI, ARCH-STUDIO, REQ-UI-02
describe("Studio set-up", () => {
  it("says it is looking for the local engine, and lets nothing start until it answers", async () => {
    const answer = deferred<{ body: unknown }>();
    replies["GET /api/status"] = answer.promise;
    const studio = await open();
    expect(studio.text()).toContain("Finding local engine");
    expect(studio.button("Choose folder").disabled).toBe(true);
    await act(async () => answer.resolve({ body: status }));
    expect(studio.text()).toContain("Local engine ready");
    expect(studio.button("Choose folder").disabled).toBe(false);
  });

  it("tells the person how to start the engine when it does not answer", async () => {
    replies["GET /api/status"] = { status: 503, body: {} };
    const studio = await open();
    expect(studio.text()).toContain("Start with pnpm studio");
    await studio.type("Photo folder path", "/photos/coast");
    expect(studio.button("Build my Wanderpage").disabled).toBe(true);
  });

  it("without an OpenAI key, says where to add one and does not offer to exclude people", async () => {
    replies["GET /api/status"] = { body: { ...status, openaiConfigured: false } };
    const studio = await open();
    expect(studio.text()).toContain("Add OPENAI_API_KEY to /work/wanderpage/.env.local");
    expect(studio.field("Exclude").disabled).toBe(true);
    expect((studio.field("Include") as HTMLInputElement).checked).toBe(true);
    expect(studio.text()).toContain("Requires an OpenAI API key.");
  });

  it("with an OpenAI key, leaves people out unless the person chooses otherwise", async () => {
    const studio = await open();
    expect((studio.field("Exclude") as HTMLInputElement).checked).toBe(true);
    expect(studio.text()).not.toContain("No OpenAI key found");
  });

  it("fills in the folder the person picked, and shows that the picker is open", async () => {
    const picked = deferred<{ body: unknown }>();
    replies["POST /api/folders/pick"] = picked.promise;
    const studio = await open();
    await studio.click(studio.button("Choose folder"));
    expect(studio.button("Choosing…").disabled).toBe(true);
    await act(async () => picked.resolve({ body: { path: "/photos/coast" } }));
    expect(studio.field("Photo folder path").value).toBe("/photos/coast");
    expect(studio.button("Choose folder").disabled).toBe(false);
  });

  it("shows why the folder picker failed and keeps the typed folder", async () => {
    replies["POST /api/folders/pick"] = { status: 400, body: { error: "Folder selection was cancelled." } };
    const studio = await open();
    await studio.type("Photo folder path", "/photos/typed");
    await studio.click(studio.button("Choose folder"));
    expect(studio.alert()).toBe("Folder selection was cancelled.");
    expect(studio.field("Photo folder path").value).toBe("/photos/typed");
  });

  it("does not start a job for a folder of blanks", async () => {
    const studio = await open();
    await studio.type("Photo folder path", "   ");
    expect(studio.button("Build my Wanderpage").disabled).toBe(true);
    await studio.submit();
    expect(sent.map(item => item.call)).not.toContain("POST /api/jobs");
  });

  it.each([
    ["Region only", "broad"],
    ["No locations", "hidden"],
    ["Closer", "precise"],
    ["Approximate", "approximate"],
  ])("sends the choices the person made, with location privacy %s", async (label, privacy) => {
    replies["POST /api/jobs"] = { body: { id: "a1" } };
    replies["GET /api/jobs/a1"] = { body: job() };
    const studio = await open();
    await studio.type("Photo folder path", "  /photos/coast ");
    await studio.type("Story title", " Late September ");
    await studio.type("Maximum edit", "24");
    await studio.click(studio.field("Closer"));
    await studio.click(studio.field(label));
    await studio.click(studio.field("Include"));
    expect(studio.text()).toContain("24 photos");
    await studio.submit();
    expect(sent.find(item => item.call === "POST /api/jobs")?.body).toEqual({
      input: "/photos/coast",
      title: "Late September",
      people: "include",
      maxPhotos: 24,
      privacy,
    });
  });

  it("keeps the form and shows the reason when a job is refused", async () => {
    replies["POST /api/jobs"] = { status: 409, body: { error: "A Wanderpage story is already being generated." } };
    const studio = await open();
    await studio.type("Photo folder path", "/photos/coast");
    await studio.submit();
    expect(studio.alert()).toBe("A Wanderpage story is already being generated.");
    expect(studio.button("Build my Wanderpage").disabled).toBe(false);
  });

  it("names the status code when the server gives no reason", async () => {
    replies["POST /api/jobs"] = { status: 500, body: {} };
    const studio = await open();
    await studio.type("Photo folder path", "/photos/coast");
    await studio.submit();
    expect(studio.alert()).toBe("Request failed (500)");
  });

  it("says when the trip library cannot be read, and still lets a new trip start", async () => {
    replies["GET /api/trips"] = { status: 500, body: { error: "The trip folder is locked." } };
    const studio = await open();
    expect(studio.alert()).toBe("The trip folder is locked.");
    expect(studio.text()).not.toContain("Past edits");
    await studio.type("Photo folder path", "/photos/coast");
    expect(studio.button("Build my Wanderpage").disabled).toBe(false);
  });
});

// @verifies DES-STUDIO-UI, ARCH-STUDIO, REQ-UI-02
describe("Studio progress", () => {
  async function start(next: Reply) {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    replies["POST /api/jobs"] = { body: { id: "a1" } };
    replies["GET /api/jobs/a1"] = [{ body: job() }, next];
    const studio = await open();
    await studio.type("Photo folder path", "/photos/coast");
    await studio.submit();
    return studio;
  }
  const poll = () => act(async () => vi.advanceTimersByTime(650));

  it("shows the stage, then the finished edit with what was left out, then stops asking", async () => {
    const studio = await start({ body: finished() });
    expect(studio.text()).toContain("Reading the light");
    expect(studio.text()).toContain("52%");
    expect(studio.text()).toContain("EDIT IN PROGRESS");
    expect(studio.text()).toContain("coast");
    await poll();
    expect(studio.text()).toContain("Draft ready for review");
    expect(studio.text()).toContain("8 selected · 2 left out · 3 duplicates removed");
    expect(studio.text()).toContain("PROOF READY");
    const asked = sent.length;
    await poll();
    expect(sent).toHaveLength(asked);
  });

  it("goes back to the form with the reason when the edit fails", async () => {
    const studio = await start({ body: job({ status: "failed", error: "No photos could be read." }) });
    await poll();
    expect(studio.alert()).toBe("No photos could be read.");
    expect(studio.text()).toContain("EDIT FAILED");
    expect(studio.button("Build my Wanderpage").disabled).toBe(false);
  });

  it("says so when a failed edit gives no reason", async () => {
    const studio = await start({ body: job({ status: "failed" }) });
    await poll();
    expect(studio.alert()).toBe("Trip generation failed.");
  });

  it("keeps the progress on screen when one status check fails, and clears the error on the next", async () => {
    const studio = await start({ status: 500, body: { error: "Status is not available." } });
    replies["GET /api/jobs/a1"] = [{ status: 500, body: { error: "Status is not available." } }, { body: job() }];
    await poll();
    expect(studio.alert()).toBe("Status is not available.");
    expect(studio.text()).toContain("Reading the light");
    await poll();
    expect(studio.alert()).toBeUndefined();
  });

  it("marks a basic edit and a failed privacy check on the finished story", async () => {
    const studio = await start({
      body: finished({
        summary: { basicEdit: true },
        review: { privacy: { passed: false, exportedFiles: 0 }, destinations: [], sourceCount: 0 },
      }),
    });
    await poll();
    expect(studio.text()).toContain("This is a basic edit");
    expect(studio.text()).toContain("Needs attention");
    expect(studio.text()).toContain("0 duplicates removed");
  });
});

// @verifies DES-STUDIO-UI, ARCH-STUDIO, REQ-UI-03
describe("Studio review", () => {
  it("lists past edits and opens one with its private images", async () => {
    replies["GET /api/trips"] = {
      body: {
        trips: [
          { slug: "pacific-line", manifest: draftTrip },
          { slug: "old", manifest: { ...demo, title: "Old road", published: true } },
        ],
      },
    };
    const studio = await open();
    expect(studio.button("Old road").textContent).toContain("Published");
    expect(studio.button(draftTrip.title).textContent).toContain("Draft");
    await studio.click(studio.button(draftTrip.title));
    expect(studio.host.querySelector("h1")?.textContent).toBe(draftTrip.title);
    const image = studio.host.querySelector(`img[alt="${first.alt}"]`);
    expect(image?.getAttribute("src")).toBe("/api/trips/pacific-line/assets/haystack-dawn-thumb.webp");
    expect(studio.host.querySelector('a[href="/report/pacific-line"]')).not.toBeNull();
  });

  it("shows why a trip did not open", async () => {
    replies["GET /api/trips/pacific-line"] = { status: 404, body: { error: "Trip not found." } };
    const studio = await openDraft();
    expect(studio.alert()).toBe("Trip not found.");
    expect(studio.text()).toContain("Past edits");
  });

  it("saves every text the person changed, as a draft", async () => {
    const studio = await openDraft(),
      chapter = draftTrip.chapters[0]!;
    await studio.type("Title", "Our coast");
    await studio.type("Subtitle", "Four grey days");
    await studio.type("Opening note", "It rained.");
    await studio.type("Closing note", "We went home.");
    await studio.type(`Title for ${chapter.id}`, "Fog");
    await studio.type(`Narrative for ${chapter.id}`, "We saw little.");
    await studio.type(`Caption for ${first.alt}`, "The stack");
    await studio.type(`Caption for ${second.alt}`, "");
    const saved = await save(studio);
    expect(saved).toMatchObject({
      title: "Our coast",
      subtitle: "Four grey days",
      opening: "It rained.",
      closing: "We went home.",
      published: false,
    });
    expect(saved.chapters[0]).toMatchObject({ title: "Fog", narrative: "We saw little." });
    expect(saved.chapters[1]).toEqual(draftTrip.chapters[1]);
    expect(saved.photos[0]?.caption).toBe("The stack");
    expect(saved.photos[1]).not.toHaveProperty("caption");
  });

  it("removes a stop from the route, the photos and the chapters", async () => {
    const studio = await openDraft(),
      stop = draftTrip.destinations[0]!;
    await studio.click(studio.button(`Remove ${stop.name} from the public route`));
    expect(studio.text()).toContain("3 approximate stops");
    const saved = await save(studio);
    expect(saved.destinations.map(item => item.id)).not.toContain(stop.id);
    // The whole saved story, not only the lists: no link to a place the person took out may remain.
    expect(JSON.stringify({ ...saved, sources: [] })).not.toContain(`"${stop.id}"`);
  });

  it("moves a frame, keeps each chapter in the same order, and stops at both ends", async () => {
    const studio = await openDraft(),
      last = draftTrip.photos.at(-1)!;
    expect(studio.button("Earlier", frame(studio, first.alt)).disabled).toBe(true);
    expect(studio.button("Later", frame(studio, last.alt)).disabled).toBe(true);
    await studio.click(studio.button("Later", frame(studio, first.alt)));
    let saved = await save(studio);
    expect(saved.photos.slice(0, 3).map(photo => photo.id)).toEqual([second.id, first.id, third.id]);
    const rank = saved.photos.map(photo => photo.id);
    for (const chapter of saved.chapters)
      expect(chapter.photoIds).toEqual([...chapter.photoIds].sort((left, right) => rank.indexOf(left) - rank.indexOf(right)));
    await studio.click(studio.button("Earlier", frame(studio, first.alt)));
    saved = await save(studio);
    expect(saved.photos.map(photo => photo.id)).toEqual(draftTrip.photos.map(photo => photo.id));
  });

  it("removes a frame and brings it back", async () => {
    const studio = await openDraft();
    await studio.click(studio.button("Remove", frame(studio, second.alt)));
    expect(studio.text()).toContain("7 selected");
    expect((await save(studio)).photos.map(photo => photo.id)).not.toContain(second.id);
    await studio.click(studio.button(`Restore ${second.alt}`));
    expect(studio.text()).toContain("8 selected");
    expect(studio.text()).not.toContain("Removed in this review");
    expect((await save(studio)).photos.map(photo => photo.id)).toContain(second.id);
  });

  it("does not let the last frame go", async () => {
    replies["GET /api/trips/pacific-line"] = { body: { manifest: { ...draftTrip, photos: [first] } } };
    const studio = await openDraft();
    expect(studio.button("Remove", frame(studio, first.alt)).disabled).toBe(true);
  });

  it("changes the hero frame", async () => {
    const studio = await openDraft();
    expect(frame(studio, first.alt).textContent).toContain("Selected frame");
    await studio.click(studio.button("Hero", frame(studio, first.alt)));
    expect(frame(studio, first.alt).textContent).toContain("Hero frame");
    expect((await save(studio)).heroPhotoId).toBe(first.id);
  });

  it("holds the buttons while a save is open, and keeps the edit when the save fails", async () => {
    const answer = deferred<{ status?: number; body: unknown }>();
    replies["PATCH /api/trips/pacific-line"] = answer.promise;
    const studio = await openDraft();
    await studio.type("Title", "Our coast");
    await studio.click(studio.button("Save draft"));
    expect(studio.button("Saving…").disabled).toBe(true);
    expect(studio.button("Save draft").disabled).toBe(true);
    expect(studio.button("Delete trip").disabled).toBe(true);
    await act(async () => answer.resolve({ status: 400, body: { error: "Unpublish this trip before editing its draft." } }));
    expect(studio.alert()).toBe("Unpublish this trip before editing its draft.");
    expect(studio.field("Title").value).toBe("Our coast");
    expect(studio.button("Save draft").disabled).toBe(false);
  });

  it("saves the open edit before it publishes, then names the folder to share", async () => {
    replies["POST /api/trips/pacific-line/publish"] = { body: { manifest: { ...draftTrip, title: "Our coast", published: true } } };
    const studio = await openDraft();
    await studio.type("Title", "Our coast");
    await studio.click(studio.button("Publish this story"));
    const calls = sent.map(item => item.call);
    expect(savedManifest().title).toBe("Our coast");
    expect(calls.indexOf("PATCH /api/trips/pacific-line")).toBeLessThan(calls.indexOf("POST /api/trips/pacific-line/publish"));
    expect(studio.text()).toContain("Published story");
    expect(studio.text()).toContain("/work/wanderpage/out/site");
    expect(studio.host.querySelector('a[href="/trips/pacific-line"]')?.textContent).toContain("Open published story");
    expect(studio.text()).not.toContain("Make this story yours");
  });

  it("does not publish when the save before it fails", async () => {
    replies["PATCH /api/trips/pacific-line"] = { status: 400, body: { error: "Keep at least one selected photo in the story." } };
    const studio = await openDraft();
    await studio.click(studio.button("Publish this story"));
    expect(studio.alert()).toBe("Keep at least one selected photo in the story.");
    expect(sent.map(item => item.call)).not.toContain("POST /api/trips/pacific-line/publish");
    expect(studio.text()).toContain("Draft ready for review");
  });

  it("takes a published story back to a draft without saving over it", async () => {
    const published = { ...draftTrip, published: true };
    replies["GET /api/trips/pacific-line"] = { body: { manifest: published } };
    replies["POST /api/trips/pacific-line/unpublish"] = { body: { manifest: draftTrip } };
    const studio = await openDraft();
    expect(studio.host.querySelector(`img[alt="${first.alt}"]`)?.getAttribute("src")).toBe(first.srcThumb);
    await studio.click(studio.button("Unpublish"));
    expect(studio.text()).toContain("Draft ready for review");
    expect(sent.some(item => item.call.startsWith("PATCH"))).toBe(false);
  });

  it("deletes a trip only after the person confirms, and says the originals are safe", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    replies["DELETE /api/trips/pacific-line"] = { body: { deleted: "pacific-line" } };
    const studio = await openDraft();
    await studio.click(studio.button("Delete trip"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("not your originals"));
    expect(sent.map(item => item.call)).not.toContain("DELETE /api/trips/pacific-line");
    replies["GET /api/trips"] = { body: { trips: [] } };
    confirm.mockReturnValue(true);
    await studio.click(studio.button("Delete trip"));
    expect(sent.map(item => item.call)).toContain("DELETE /api/trips/pacific-line");
    expect(studio.text()).toContain("AWAITING SOURCE");
    expect(studio.text()).not.toContain("Past edits");
  });

  it("keeps the trip open when the delete fails", async () => {
    vi.stubGlobal("confirm", () => true);
    replies["DELETE /api/trips/pacific-line"] = { status: 400, body: { error: "The site could not be rebuilt." } };
    const studio = await openDraft();
    await studio.click(studio.button("Delete trip"));
    expect(studio.alert()).toBe("The site could not be rebuilt.");
    expect(studio.host.querySelector("h1")?.textContent).toBe(draftTrip.title);
    expect(studio.button("Delete trip").disabled).toBe(false);
  });

  it("returns to an empty set-up for another trip", async () => {
    const studio = await openDraft();
    await studio.click(studio.button("Make another"));
    expect(studio.text()).toContain("AWAITING SOURCE");
    expect(studio.text()).toContain("Past edits");
  });
});
