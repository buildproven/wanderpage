// BUI-2807: DESIGN.md, REQUIREMENTS.md and README.md describe what the release scripts and the hosted MCP server do now. Every claim a test
// can tie to code (a constant, a URI, a tool name, a workflow file) is read from the code, so the text cannot drift from it again.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { currentDisclosureVersion, uploadConsentText } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { NEON_QUERY_TIMEOUT_MS } from "@/lib/web/neon-repository";
import { curationLeaseMs, curationRevision, StoryService, type CurationMedia } from "@/lib/web/story-service";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { JWKS_BUDGET_MS, MCP_REQUEST_BUDGET_MS } from "@/app/api/mcp/_hosted/http";
import { createHostedServer } from "@/app/api/mcp/_hosted/server";
import { uploadPickerMimeType, uploadPickerUri } from "@/app/api/mcp/_hosted/upload-page";
import { repoRoot } from "../helpers/workspace";

const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const design = read("docs/DESIGN.md");
const flat = (text: string) => text.replace(/\s+/g, " ");

/** The text of one design unit, from its heading to the next unit, with line breaks folded into spaces. */
function unit(id: string) {
  const start = design.indexOf(`### ${id} `);
  expect(start, `${id} is in docs/DESIGN.md`).toBeGreaterThan(-1);
  const next = design.indexOf("\n### ", start + 1);
  return flat(design.slice(start, next === -1 ? undefined : next));
}

// @verifies DES-REL-RELEASE, ARCH-RELEASE, REQ-REL-02
describe("BUI-2807 R1: DES-REL-RELEASE names the main-CI, frozen-install and CHANGELOG checks", () => {
  const release = unit("DES-REL-RELEASE");

  it("says release-preflight.ts requires a successful quality run on main's HEAD, with the workflow file the script reads", () => {
    const script = read("scripts/release-preflight.ts");
    const workflow = /const qualityWorkflow = "([^"]+)"/.exec(script)?.[1];
    expect(workflow).toBe("quality.yml");
    expect(existsSync(join(repoRoot, ".github", "workflows", workflow ?? "missing"))).toBe(true);
    expect(release).toContain("`release-preflight.ts`");
    expect(release).toContain(`\`quality\` workflow (\`${workflow}\`)`);
    expect(release).toMatch(/main's HEAD/);
    expect(release).toMatch(/main's CI must be green before a release \(BUI-2093/);
    expect(release).not.toMatch(/release-preflight\.ts` checks prerequisites/);
  });

  it("says the preflight runs a frozen-lockfile install that the script really runs", () => {
    expect(read("scripts/release-preflight.ts")).toContain('["install", "--frozen-lockfile"]');
    expect(release).toContain("pnpm install --frozen-lockfile");
    expect(release).toContain("BUI-2137");
  });

  it("names the CHANGELOG check of release-open-pr.ts and the module that holds it", () => {
    expect(read("scripts/release-open-pr.ts")).toContain("changelogProblem(");
    expect(release).toMatch(/release-open-pr\.ts` first reads each manifest's top-level version/);
    expect(release).toMatch(/checks `CHANGELOG\.md` for the next version through `release-changelog\.ts` \(BUI-2137\)/);
    expect(release).toContain("`## <version>` entry");
  });

  it("is reachable from the package scripts the text names", () => {
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
    for (const name of ["release:patch", "release:minor", "release:major"]) expect(scripts[name]).toContain("pnpm release:preflight");
    expect(release).toContain("`pnpm release:patch`");
  });

  it("is said in the README too: main's CI must be green before a release", () => {
    expect(flat(read("README.md"))).toMatch(
      /main's CI must be green first: `pnpm release:\*` refuses a `main` HEAD with no successful `quality` run/
    );
  });
});

// @verifies DES-WEB-SESSION, DES-WEB-UI, DES-WEB-PRIVACY, ARCH-WEB-UI, REQ-WEB-02
describe("BUI-2807 R2: the design names lib/consent.ts uploadConsentText as the consent source", () => {
  it("names it in the session, UI and privacy units, and the code that shows it imports it", () => {
    expect(uploadConsentText).toContain("source uploads expiring after 24 hours");
    expect(currentDisclosureVersion).toMatch(/^\d{4}-\d{2}-\d{2}-/);
    for (const id of ["DES-WEB-SESSION", "DES-WEB-UI", "DES-WEB-PRIVACY"]) expect(unit(id), id).toContain("uploadConsentText");
    expect(unit("DES-WEB-SESSION")).toContain("`currentDisclosureVersion`");
    expect(unit("DES-WEB-SESSION")).not.toMatch(/consent\.ts` defines the current disclosure version\./);
    expect(read("components/DraftControls.tsx")).toContain('import { uploadConsentText } from "@/lib/consent"');
    expect(read("app/api/mcp/_hosted/upload-page.ts")).toContain('import { uploadConsentText } from "@/lib/consent"');
  });
});

// @verifies DES-WEB-MCP, DES-WEB-PRIVACY, DES-WEB-STORY, ARCH-WEB-MCP, REQ-WEB-12
describe("BUI-2807 R3: the design describes open signup", () => {
  it("DES-WEB-MCP names WANDERPAGE_SIGNUP, both modes, per-subject sessions and the subject each mode signs", () => {
    const mcp = unit("DES-WEB-MCP");
    expect(mcp).toContain("### DES-WEB-MCP Hosted MCP endpoint and sign-in");
    expect(mcp).not.toContain("owner sign-in");
    for (const phrase of [
      "`WANDERPAGE_SIGNUP`",
      "`open`",
      "`servedSubject`",
      "`WANDERPAGE_OWNER_SUBJECT`",
      "`github:<id>`",
      "that subject's own owner session",
    ])
      expect(mcp, phrase).toContain(phrase);
    expect(mcp).toMatch(/in owner mode a server built for another subject refuses every tool/);
    expect(mcp).not.toMatch(/; a server built for another subject refuses every tool\./);
    const http = read("app/api/mcp/_hosted/http.ts");
    expect(http).toContain("function servedSubject(");
    expect(http).toContain("subject.toLowerCase() === ownerSubject.toLowerCase()");
    // The open-mode subject is `github:<id>` and the owner subject a login, so the design must not claim the owner keeps owner-mode stories.
    expect(read("node_modules/@buildproven/mcp-oauth/dist/oauth-server.js")).toContain(
      "const GITHUB_SUBJECT_PATTERN = /^github:[1-9][0-9]*$/;"
    );
    expect(mcp).toMatch(/in open mode it is `github:<id>`, the immutable GitHub user id/);
    expect(mcp).toMatch(/the owner's open-mode subject gets a new owner session and does not see the stories bound in owner mode/);
    expect(mcp).not.toContain("the owner keeps the session and stories bound before signup opened");
  });

  it("DES-WEB-MCP names the per-account story-limit refusal", () => {
    expect(unit("DES-WEB-MCP")).toMatch(/refuses with a message that names the limit \(3 stories in any 24 hours\)/);
    expect(read("app/api/mcp/_hosted/server.ts")).toContain("const sessionStoryLimit = 3;");
  });

  it("DES-WEB-PRIVACY says who can sign in follows WANDERPAGE_SIGNUP, as the page does", () => {
    const privacy = unit("DES-WEB-PRIVACY");
    expect(privacy).toContain("`WANDERPAGE_SIGNUP`");
    expect(privacy).not.toContain("the one-owner GitHub sign-in");
    expect(read("app/privacy/page.tsx")).toContain('signupMode("WANDERPAGE") === "open"');
  });

  it("DES-WEB-STORY says an owner session is any signed-in account's, governed by the signup and owner-generation settings", () => {
    const story = unit("DES-WEB-STORY");
    expect(story).not.toContain("(the hosted MCP owner)");
    expect(story).toMatch(/with `WANDERPAGE_SIGNUP=open` \(BUI-2215\) every signed-in GitHub account gets one/);
    expect(story).toMatch(/`WANDERPAGE_SIGNUP` and `WANDERPAGE_OWNER_GENERATION_ENABLED` govern those accounts/);
    expect(story).toMatch(/`WANDERPAGE_GENERATION_ENABLED` governs only the anonymous creator/);
  });
});

// @verifies DES-WEB-MCP, ARCH-WEB-MCP, REQ-WEB-12
describe("BUI-2807 R4: the design describes the in-chat photo picker, the request budget and every hosted tool", () => {
  const mcp = unit("DES-WEB-MCP");

  it("names the picker resource, its media type and the text/plain reservation", () => {
    expect(uploadPickerUri).toBe("ui://wanderpage/upload-photos.html");
    expect(mcp).toContain(`\`${uploadPickerUri}\``);
    expect(mcp).toContain(`\`${uploadPickerMimeType}\``);
    expect(mcp).toMatch(/`POST \/upload\/<token>` is a `text\/plain` JSON body/);
    expect(mcp).toMatch(/does not use the link, so the browser link still works/);
    expect(mcp).toContain("`UploadService.reserve`");
  });

  it("names the request budgets with the values the code sets", () => {
    expect([MCP_REQUEST_BUDGET_MS, JWKS_BUDGET_MS, NEON_QUERY_TIMEOUT_MS]).toEqual([9_000, 4_000, 5_000]);
    expect(mcp).toContain("`MCP_REQUEST_BUDGET_MS` (9 s)");
    expect(mcp).toContain("`JWKS_BUDGET_MS` (4 s)");
    expect(mcp).toContain("`NEON_QUERY_TIMEOUT_MS` (5 s");
    expect(mcp).toContain("`mcp_request`");
    expect(mcp).toMatch(/`tools\.listChanged` and `resources\.listChanged` as `false`/);
    expect(read("app/api/mcp/_hosted/server.ts")).toContain(
      "registerCapabilities({ tools: { listChanged: false }, resources: { listChanged: false } })"
    );
  });

  it("names every tool the hosted server registers", async () => {
    const repository = new MemoryStoryRepository(),
      stories = new StoryService(repository, { start: async () => ({ workflowRunId: "workflow" }) }, undefined, value => `hash:${value}`),
      sessions = new HostedOwnerSessions({
        service: stories,
        repository,
        bindings: new MemoryOwnerBindingStore(),
        key: "k".repeat(40),
        hashSecret: value => `hash:${value}`,
      }),
      server = createHostedServer({
        stories,
        sessions,
        subject: "login",
        ownerSubject: "login",
        publicOrigin: "https://trips.example.com",
      }),
      client = new Client({ name: "design-text-test", version: "1.0.0" }),
      [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(["get_photos", "save_curation", "start_generation", "upload_photos", "run_tool"]));
    for (const name of names) expect(mcp, name).toContain(`\`${name}\``);
  });
});

// @verifies DES-WEB-MCP, DES-WEB-STORY, ARCH-WEB-STORY, REQ-WEB-13
describe("BUI-2807 R5: the design and requirements describe get_photos, save_curation and start_generation", () => {
  const mcp = unit("DES-WEB-MCP"),
    story = unit("DES-WEB-STORY");

  it("DES-WEB-STORY names the curation methods, the claude-v1 revision and the lease", () => {
    expect(curationRevision).toBe("claude-v1");
    expect(curationLeaseMs).toBe(5 * 60 * 1000);
    for (const phrase of [
      "`listCurationPhotos`",
      "`saveCuration`",
      "`claude-v1` (`curationRevision`)",
      "`queueRun` leaves out",
      "`curationLeaseMs` (5 minutes)",
      "`namesNoPerson: true`",
    ])
      expect(story, phrase).toContain(phrase);
  });

  it("DES-WEB-MCP names both tools and says start_generation queues no run", () => {
    expect(mcp).toMatch(/`get_photos` and `save_curation` \(BUI-2205\)/);
    expect(mcp).toMatch(/`start_generation` queues no run \(BUI-2206\)/);
    expect(mcp).not.toContain("`queueGeneration` (one run; a disabled policy is refused by name)");
    expect(mcp).not.toMatch(/`start_generation` calls `queueGeneration`/);
    expect(read("app/api/mcp/_hosted/server.ts")).not.toContain("queueGeneration");
  });

  it("REQUIREMENTS.md has REQ-WEB-13, and ARCHITECTURE.md has ARCH-WEB-STORY satisfy it", () => {
    const requirements = read("docs/REQUIREMENTS.md"),
      heading = requirements.indexOf("### REQ-WEB-13 ");
    expect(heading).toBeGreaterThan(-1);
    const body = flat(requirements.slice(heading, requirements.indexOf("\n### ", heading + 1)));
    for (const phrase of [
      "`get_photos`",
      "`save_curation`",
      "`namesNoPerson: true`",
      "`start_generation` shall refuse a story with no saved curation",
    ])
      expect(body, phrase).toContain(phrase);
    expect(body).toContain("**Needs:** SN-10");
    expect(flat(read("docs/ARCHITECTURE.md"))).toMatch(/### ARCH-WEB-STORY .*\*\*Satisfies:\*\* [^#]*REQ-WEB-13/);
  });
});

// @verifies DES-WEB-MCP, DES-WEB-STORY, ARCH-WEB-STORY, REQ-WEB-13
describe("BUI-2807 R6: the hosted tools behave as REQ-WEB-13 and the design say", () => {
  let photo: Buffer;
  beforeAll(async () => {
    photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#7a8c99" } })
      .jpeg()
      .toBuffer();
  });

  async function setup() {
    const repository = new MemoryStoryRepository(),
      written = new Map<string, Buffer>(),
      media: CurationMedia = {
        read: async () => photo,
        write: async (pathname, bytes) => {
          written.set(pathname, bytes);
        },
      },
      stories = new StoryService(
        repository,
        { start: async () => ({ workflowRunId: "workflow" }) },
        undefined,
        value => `hash:${value}`,
        () => ({ enabled: true, dailyLimit: 25 }),
        async () => undefined,
        media
      ),
      sessions = new HostedOwnerSessions({
        service: stories,
        repository,
        bindings: new MemoryOwnerBindingStore(),
        key: "k".repeat(40),
        hashSecret: value => `hash:${value}`,
      }),
      server = createHostedServer({
        stories,
        sessions,
        subject: "login",
        ownerSubject: "login",
        publicOrigin: "https://trips.example.com",
      }),
      client = new Client({ name: "curation-text-test", version: "1.0.0" }),
      [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const created = await stories.createStory(await sessions.secretFor("login"), {
      title: "Lisbon",
      peopleMode: "exclude",
      locationPrivacy: "approximate",
      termsVersion: currentDisclosureVersion,
      uploadConsentVersion: currentDisclosureVersion,
    });
    const ids = ["a", "b"].map(suffix => `${created.id.slice(0, 8)}-photo-${suffix}`);
    for (const [index, id] of ids.entries())
      await repository.createUpload({
        id,
        storyId: created.id,
        blobPath: `sources/${created.id}/${id}.jpg`,
        originalName: `${id}.jpg`,
        declaredType: "image/jpeg",
        status: "confirmed",
        createdAt: new Date(Date.UTC(2026, 10, 24, 0, 0, index)),
        confirmedAt: new Date(),
      });
    return { client, repository, storyId: created.id, ids };
  }

  const text = (response: { content: unknown }) => (response.content as Array<{ text?: string }>)[0]?.text ?? "";
  const curation = (ids: string[], namesNoPerson: boolean) => ({
    title: "Tiles",
    intro: "Steep streets and river light.",
    namesNoPerson,
    photos: ids.map(photoId => ({ photoId, caption: "A tiled facade.", containsPeople: false })),
  });

  it("start_generation refuses a story with no saved curation and queues no run", async () => {
    const { client, repository, storyId } = await setup();
    const refused = await client.callTool({ name: "start_generation", arguments: { storyId } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("has no saved curation");
    expect(await repository.findStory(storyId)).toMatchObject({ status: "uploading" });
  });

  it("save_curation without namesNoPerson: true stores nothing", async () => {
    const { client, repository, storyId, ids } = await setup();
    const refused = await client.callTool({ name: "save_curation", arguments: { storyId, ...curation(ids, false) } });
    expect(refused.isError).toBe(true);
    expect(await repository.findStory(storyId)).toMatchObject({ status: "uploading" });
  });

  it("get_photos pages the previews, save_curation saves a claude-v1 draft, and start_generation then confirms it", async () => {
    const { client, repository, storyId, ids } = await setup();
    const page = await client.callTool({ name: "get_photos", arguments: { storyId } });
    expect(page.isError).not.toBe(true);
    expect((page.content as Array<{ type: string }>).filter(block => block.type === "image")).toHaveLength(2);
    expect(page.structuredContent).toMatchObject({ total: 2, nextCursor: null });
    const saved = await client.callTool({ name: "save_curation", arguments: { storyId, ...curation(ids, true) } });
    expect(saved.isError).not.toBe(true);
    const story = await repository.findStory(storyId);
    expect(story).toMatchObject({ status: "draft", processorRevision: curationRevision });
    expect(story?.manifest).toBeDefined();
    const confirmed = await client.callTool({ name: "start_generation", arguments: { storyId } });
    expect(confirmed.isError).not.toBe(true);
    expect(confirmed.structuredContent).toMatchObject({ id: storyId, status: "draft" });
  });
});
