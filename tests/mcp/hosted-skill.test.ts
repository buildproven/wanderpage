// BUI-2336: the hosted server serves the Wanderpage skill over MCP (Skills extension, SEP-2640), and a client without the extension
// sees the tool surface it saw before.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SKILLS_EXTENSION_ID, SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { createMcpHandler, InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { createHostedServer } from "@/app/api/mcp/_hosted/server";
import { wanderpageSkillMarkdown } from "@/app/api/mcp/_hosted/skill";

const owner = "owner-login",
  /** The fixture copy: the repo's own SKILL.md, which the plugin marketplace also ships. */
  skillFile = readFileSync(path.join(process.cwd(), "skills/wanderpage/SKILL.md"), "utf8");

function hostedServer() {
  const repository = new MemoryStoryRepository(),
    stories = new StoryService(
      repository,
      { start: async () => ({ workflowRunId: "workflow-1" }) },
      undefined,
      value => `hash:${value}`,
      () => ({ enabled: true, dailyLimit: 25 }),
      async () => undefined
    ),
    sessions = new HostedOwnerSessions({
      service: stories,
      repository,
      bindings: new MemoryOwnerBindingStore(),
      key: "k".repeat(40),
      hashSecret: value => `hash:${value}`,
    });
  return createHostedServer({ stories, sessions, subject: owner, ownerSubject: owner, publicOrigin: "https://trips.example.com" });
}

async function connected() {
  const client = new Client({ name: "hosted-skill-test", version: "1.0.0" }),
    [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([hostedServer().connect(serverSide), client.connect(clientSide)]);
  return client;
}

/** A client that speaks the 2026-07-28 revision to the per-request HTTP handler, as production serves it (`http.ts`). */
async function connectedOverHttp() {
  const handler = createMcpHandler(() => hostedServer()),
    client = new Client({ name: "hosted-skill-http-test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } }),
    transport = new StreamableHTTPClientTransport(new URL("https://trips.example.com/api/mcp"), {
      fetch: (input, init) => handler.fetch(new Request(input, init)),
    });
  await client.connect(transport);
  return client;
}

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-AGENT-1
describe("BUI-2336 R1: a client with the Skills extension", () => {
  it("lists one skill named wanderpage whose SKILL.md is the repo's SKILL.md", async () => {
    const client = await connected(),
      skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    const listing = await skills.list();
    expect(listing.invalid).toEqual([]);
    expect(listing.skills).toHaveLength(1);
    const [entry] = listing.skills;
    expect(entry?.uri).toBe("skill://wanderpage/SKILL.md");
    expect(entry?.frontmatter.name).toBe("wanderpage");
    expect(entry?.frontmatter.description).toBe(skillFile.match(/^description: (.+)$/m)?.[1]);
    const file = await skills.read(entry!);
    expect(file.verified).toBe(true);
    expect(file.text).toBe(skillFile);
    expect((await skills.get("skill://wanderpage/SKILL.md")).skill).toEqual(entry);
  });

  it("serves the same skill over the 2026-07-28 HTTP handler, with the cache fields that revision requires", async () => {
    const client = await connectedOverHttp(),
      skills = new SkillsClient(client),
      listing = await skills.list();
    expect(listing.skills.map(skill => skill.frontmatter.name)).toEqual(["wanderpage"]);
    expect(listing.ttlMs).toBeTypeOf("number");
    expect(listing.cacheScope).toBe("private");
    expect((await skills.read(listing.skills[0]!)).text).toBe(skillFile);
  });

  it("refuses a skill URI it does not serve", async () => {
    const skills = new SkillsClient(await connected());
    await expect(skills.get("skill://other/SKILL.md")).rejects.toThrow(/No skill is served/);
    await expect(skills.get("skill://wanderpage/references/GUIDE.md")).rejects.toThrow(/No skill is served/);
  });
});

// @verifies DES-WEB-MCP, REQ-AGENT-1
describe("BUI-2336 R2: the served skill never drifts from skills/wanderpage/SKILL.md", () => {
  it("embeds exactly the text of skills/wanderpage/SKILL.md", () => {
    expect(wanderpageSkillMarkdown).toBe(skillFile);
  });
});

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-MCP-9
describe("BUI-2336 R3: a client without the Skills extension", () => {
  it("connects to a server that declares the extension and still lists only the photo picker in resources/list", async () => {
    const client = await connected();
    expect(client.getServerCapabilities()?.extensions?.[SKILLS_EXTENSION_ID]).toEqual({});
    expect((await client.listResources()).resources.map(resource => resource.uri)).toEqual(["ui://wanderpage/upload-photos.html"]);
    expect((await client.listResourceTemplates()).resourceTemplates.map(template => template.uriTemplate)).toEqual(["skill://{+path}"]);
  });

  it("sees the same tools, schemas and run_tool catalog as before the skill was served", async () => {
    const client = await connected(),
      tools = (await client.listTools()).tools.map(tool => ({
        name: tool.name,
        arguments: Object.keys(tool.inputSchema.properties ?? {}),
        required: tool.inputSchema.required ?? [],
        annotations: tool.annotations ?? null,
        meta: tool._meta ?? null,
      })),
      door = await client.callTool({ name: "run_tool", arguments: {} }),
      catalog = (door.structuredContent as { tools: Array<{ name: string; arguments: string[] }> }).tools.map(entry => ({
        name: entry.name,
        arguments: entry.arguments,
      }));
    expect(tools).toMatchInlineSnapshot(`
      [
        {
          "annotations": {
            "readOnlyHint": true,
          },
          "arguments": [],
          "meta": null,
          "name": "list_stories",
          "required": [],
        },
        {
          "annotations": {
            "readOnlyHint": true,
          },
          "arguments": [
            "storyId",
          ],
          "meta": null,
          "name": "get_story",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "title",
            "peopleMode",
            "locationPrivacy",
          ],
          "meta": null,
          "name": "create_story",
          "required": [
            "title",
            "peopleMode",
            "locationPrivacy",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
          ],
          "meta": null,
          "name": "start_generation",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": {
            "readOnlyHint": true,
          },
          "arguments": [
            "storyId",
            "cursor",
          ],
          "meta": null,
          "name": "get_photos",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
            "title",
            "intro",
            "closing",
            "namesNoPerson",
            "photos",
          ],
          "meta": null,
          "name": "save_curation",
          "required": [
            "storyId",
            "title",
            "intro",
            "photos",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
            "title",
            "version",
          ],
          "meta": null,
          "name": "set_title",
          "required": [
            "storyId",
            "title",
            "version",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
          ],
          "meta": {
            "ui": {
              "resourceUri": "ui://wanderpage/upload-photos.html",
            },
          },
          "name": "upload_photos",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
          ],
          "meta": null,
          "name": "download_page",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
          ],
          "meta": null,
          "name": "publish",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "storyId",
          ],
          "meta": null,
          "name": "unpublish",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": {
            "destructiveHint": true,
          },
          "arguments": [
            "storyId",
          ],
          "meta": null,
          "name": "delete_story",
          "required": [
            "storyId",
          ],
        },
        {
          "annotations": null,
          "arguments": [
            "tool",
            "arguments",
          ],
          "meta": null,
          "name": "run_tool",
          "required": [],
        },
      ]
    `);
    expect(catalog).toMatchInlineSnapshot(`
      [
        {
          "arguments": [
            "title*",
            "peopleMode*",
            "locationPrivacy*",
          ],
          "name": "create_story",
        },
        {
          "arguments": [
            "storyId*",
          ],
          "name": "download_page",
        },
        {
          "arguments": [
            "storyId*",
            "cursor",
          ],
          "name": "get_photos",
        },
        {
          "arguments": [
            "storyId*",
          ],
          "name": "get_story",
        },
        {
          "arguments": [],
          "name": "list_stories",
        },
        {
          "arguments": [
            "storyId*",
          ],
          "name": "publish",
        },
        {
          "arguments": [
            "tool",
            "arguments",
          ],
          "name": "run_tool",
        },
        {
          "arguments": [
            "storyId*",
            "title*",
            "intro*",
            "closing",
            "namesNoPerson",
            "photos*",
          ],
          "name": "save_curation",
        },
        {
          "arguments": [
            "storyId*",
            "title*",
            "version*",
          ],
          "name": "set_title",
        },
        {
          "arguments": [
            "storyId*",
          ],
          "name": "start_generation",
        },
        {
          "arguments": [
            "storyId*",
          ],
          "name": "unpublish",
        },
        {
          "arguments": [
            "storyId*",
          ],
          "name": "upload_photos",
        },
      ]
    `);
  });
});
