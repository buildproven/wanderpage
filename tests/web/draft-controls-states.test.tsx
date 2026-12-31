/** @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useRouter } from "next/navigation";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DraftControls from "@/components/DraftControls";
import { TripManifestSchema } from "@/lib/schemas/trip";
import { deferred, renderScreen, type Screen } from "../helpers/render";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("@/lib/web/photo-upload", () => ({ uploadPhotos: vi.fn() }));

type Story = Parameters<typeof DraftControls>[0]["story"];
const router = { push: vi.fn(), refresh: vi.fn() },
  fetchMock = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
const headerValue = "header-value";
let screen: Screen | undefined;

const story = (changes: Partial<Story> = {}): Story => ({
  id: "story-1",
  title: "Coastal notes",
  status: "draft",
  version: 4,
  peopleMode: "exclude",
  locationPrivacy: "approximate",
  ...changes,
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refused = (message?: string) => reply(message ? { error: { message } } : {}, 409);
async function open(changes: Partial<Story> = {}) {
  const props: Parameters<typeof DraftControls>[0] = { story: story(changes), csrfToken: headerValue };
  screen = await renderScreen(<DraftControls {...props} />);
  return screen;
}
const notice = (view: Screen) => view.host.querySelector('p[role="status"]')?.textContent;

beforeEach(() => {
  vi.mocked(useRouter).mockReturnValue(router as never);
  router.push.mockReset();
  router.refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await screen?.close();
  screen = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// @verifies DES-WEB-UI, ARCH-WEB-UI, REQ-WEB-06
describe("Draft controls: publish, revoke and delete", () => {
  it("publishes only when asked, holds every action meanwhile, and says it can be revoked", async () => {
    const answer = deferred<Response>();
    fetchMock.mockReturnValue(answer.promise);
    const view = await open();
    expect(view.text()).toContain("Nothing is public until you publish it.");
    expect(fetchMock).not.toHaveBeenCalled();
    await view.click(view.button("Publish this story"));
    expect(view.button("Publish this story").disabled).toBe(true);
    expect(view.button("Delete this story").disabled).toBe(true);
    await act(async () => answer.resolve(reply({ data: { story: { publicSlug: "coast" } } })));
    expect(fetchMock).toHaveBeenCalledWith("/api/stories/story-1/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-wanderpage-csrf": "header-value" },
      body: JSON.stringify({ action: "publish" }),
    });
    expect(notice(view)).toBe("Published. You can still revoke it from this private page.");
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("revokes a public story, and shows its public address until then", async () => {
    fetchMock.mockResolvedValue(reply({ data: { story: {} } }));
    const view = await open({ status: "published", publicSlug: "coast" });
    expect(view.host.querySelector('a[href="/s/coast"]')).not.toBeNull();
    expect(view.text()).toContain("This story is public by your choice.");
    expect(view.text()).not.toContain("Publish this story");
    await view.click(view.button("Revoke public access"));
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ action: "unpublish" }));
    expect(notice(view)).toBe("Public access revoked.");
  });

  it.each([
    ["Story changed in another tab.", "Story changed in another tab."],
    [undefined, "Wanderpage could not change publication status."],
  ])("does not claim to be published when the server refuses (%s)", async (given, shown) => {
    fetchMock.mockResolvedValue(refused(given));
    const view = await open();
    await view.click(view.button("Publish this story"));
    expect(notice(view)).toBe(shown);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(view.button("Publish this story").disabled).toBe(false);
  });

  it("deletes only after the person confirms it is permanent, then leaves the page", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    fetchMock.mockResolvedValue(reply({}));
    const view = await open();
    await view.click(view.button("Delete this story"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("This cannot be undone."));
    expect(fetchMock).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await view.click(view.button("Delete this story"));
    expect(fetchMock.mock.calls[0]).toMatchObject([
      "/api/stories/story-1",
      { method: "DELETE", headers: { "x-wanderpage-csrf": "header-value" } },
    ]);
    expect(router.push).toHaveBeenCalledWith("/");
  });

  it("stays on the page when the delete fails", async () => {
    vi.stubGlobal("confirm", () => true);
    fetchMock.mockResolvedValue(refused());
    const view = await open();
    await view.click(view.button("Delete this story"));
    expect(notice(view)).toBe("Wanderpage could not delete this story. Try again.");
    expect(router.push).not.toHaveBeenCalled();
    expect(view.button("Delete this story").disabled).toBe(false);
  });
});

// @verifies DES-WEB-UI, ARCH-WEB-UI, REQ-WEB-02, REQ-WEB-06
describe("Draft controls: edits and progress", () => {
  it("sends the privacy choices made before processing", async () => {
    fetchMock.mockImplementation(async (_path, init) =>
      reply({ data: { story: { ...story({ status: "uploading" }), ...(JSON.parse(String(init?.body)) as object), version: 5 } } })
    );
    const view = await open({ status: "uploading" });
    expect(view.button("Save private draft").disabled).toBe(true);
    for (const [people, location, expected] of [
      ["Allow photos", "Do not show locations", { peopleMode: "include", locationPrivacy: "hidden" }],
      ["Exclude photos", "Broad region only", { peopleMode: "exclude", locationPrivacy: "broad" }],
      ["Exclude photos", "Approximate locations", { peopleMode: "exclude", locationPrivacy: "approximate" }],
    ] as const) {
      await view.click(view.field(people));
      await view.click(view.field(location));
      await view.submit();
      expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body))).toMatchObject({ title: "Coastal notes", ...expected });
      expect(notice(view)).toBe("Private draft saved.");
      expect(view.button("Save private draft").disabled).toBe(true);
    }
  });

  it("locks the privacy choices of a finished draft but lets the title change", async () => {
    const view = await open();
    expect(view.text()).toContain("Privacy choices are fixed for this completed draft.");
    for (const group of view.host.querySelectorAll("fieldset")) expect(group.disabled).toBe(true);
    await view.type("Story title", "Fog");
    expect(view.button("Save private draft").disabled).toBe(false);
  });

  it.each([
    ["This draft changed. Reload it.", "This draft changed. Reload it."],
    [undefined, "Wanderpage could not save this draft."],
  ])("keeps the typed title when a save is refused (%s)", async (given, shown) => {
    fetchMock.mockResolvedValue(refused(given));
    const view = await open();
    await view.type("Story title", "Fog");
    await view.submit();
    expect(notice(view)).toBe(shown);
    expect(view.field("Story title").value).toBe("Fog");
    expect(view.host.querySelector("h1")?.textContent).toBe("Coastal notes");
  });

  it("asks for news every three seconds while it works, then shows the draft and stops", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const manifest = TripManifestSchema.parse(JSON.parse(readFileSync(join(process.cwd(), "data/trip.demo.json"), "utf8")));
    fetchMock.mockImplementation(async () => reply({ data: { story: story({ status: "processing" }) } }));
    const view = await open({ status: "queued" });
    expect(view.text()).toContain("Wanderpage is curating the sequence.");
    expect(view.host.querySelector('[aria-label="Private draft processing"]')).not.toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => reply({ data: { story: story({ manifest }) } }));
    await act(async () => vi.advanceTimersByTime(3000));
    expect(view.text()).toContain("Your private draft is ready.");
    expect(view.host.querySelector('[aria-label="Private draft summary"]')?.textContent).toBe(
      "8selected frames4story chapters4destination notesApprox.location boundary"
    );
    expect(router.refresh).toHaveBeenCalledTimes(1);
    const asked = fetchMock.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(9000));
    expect(fetchMock).toHaveBeenCalledTimes(asked);
  });

  it.each([
    ["The session has ended.", "The session has ended."],
    [undefined, "Wanderpage could not refresh this draft."],
  ])("shows why it cannot refresh a working draft (%s)", async (given, shown) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    fetchMock.mockImplementation(async () => refused(given));
    const view = await open({ status: "processing" });
    expect(notice(view)).toBe(shown);
  });

  it("ignores an answer that comes after the person left the page", async () => {
    const answer = deferred<Response>();
    fetchMock.mockReturnValue(answer.promise);
    const view = await open({ status: "queued" });
    await view.close();
    screen = undefined;
    await act(async () => answer.resolve(reply({ data: { story: story() } })));
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("offers the retry again when it is refused, and says the photos are still private", async () => {
    fetchMock.mockResolvedValue(refused());
    const view = await open({ status: "failed" });
    expect(view.text()).toContain("Your original photos remain private.");
    await view.click(view.button("Retry curation"));
    expect(notice(view)).toBe("Wanderpage could not retry this draft.");
    expect(view.button("Retry curation").disabled).toBe(false);
  });

  it.each([
    ["deleting", "This story is being deleted."],
    ["archived", "Wanderpage is checking the current story state."],
  ])("offers no edit, publish or retry for a story that is %s", async (state, words) => {
    const view = await open({ status: state });
    expect(view.text()).toContain(words);
    expect(view.host.querySelector("form")).toBeNull();
    expect([...view.host.querySelectorAll("button")].map(item => item.textContent)).toEqual(["Delete this story and its media"]);
  });
});
