// BUI-2837: every hosted tool the skill names is registered on the hosted server, so a renamed or removed tool cannot leave the skill
// telling Claude to call a tool that does not exist.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { createHostedServer } from "@/app/api/mcp/_hosted/server";

const owner = "owner-login",
  skill = readFileSync(path.join(process.cwd(), "skills/trip-page/SKILL.md"), "utf8"),
  hostedSection = skill.slice(skill.indexOf("## Hosted stories"), skill.indexOf("## Privacy rules")),
  /** The tools the skill's "Hosted stories" workflow names by hand; a tool the skill drops from this list is a skill change to review. */
  namedBySkill = [
    "create_story",
    "upload_photos",
    "start_generation",
    "get_story",
    "get_photos",
    "save_curation",
    "set_title",
    "download_page",
    "publish",
    "unpublish",
    "list_stories",
    "delete_story",
    "run_tool",
  ];

async function registeredTools() {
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
    }),
    server = createHostedServer({ stories, sessions, subject: owner, ownerSubject: owner, publicOrigin: "https://trips.example.com" }),
    client = new Client({ name: "hosted-skill-tools-test", version: "1.0.0" }),
    [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return (await client.listTools()).tools.map(tool => tool.name);
}

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-MCP-9
describe("BUI-2837: the skill and the hosted tool list agree", () => {
  it("registers every tool the skill's hosted workflow names", async () => {
    const registered = await registeredTools();
    expect(registered.length).toBeGreaterThan(0);
    for (const name of namedBySkill) expect(registered, `the skill names ${name}, the hosted server does not register it`).toContain(name);
  });

  it("registers every snake_case tool name the skill writes in code format in the hosted section or the description", async () => {
    const registered = await registeredTools(),
      description = /^description: (.*)$/m.exec(skill)?.[1] ?? "",
      hostedDescription = description.slice(description.indexOf("With the hosted connector"), description.indexOf("With the local server")),
      written = new Set(
        [...hostedSection.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)]
          .map(match => match[1] ?? "")
          .concat(hostedDescription.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])
      );
    expect(hostedDescription).toContain("create_story");
    expect([...written].filter(name => !registered.includes(name))).toEqual([]);
    for (const name of namedBySkill.filter(name => name.includes("_"))) expect(written.has(name), name).toBe(true);
  });
});
