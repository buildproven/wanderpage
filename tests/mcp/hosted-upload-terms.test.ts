// BUI-2941: the plugin flow records upload consent at create_story, so the terms it records must reach the owner there.
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { currentDisclosureVersion, uploadConsentText } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { createHostedServer } from "@/app/api/mcp/_hosted/server";

const owner = "owner-login",
  story = { title: "Lisbon by tram", peopleMode: "exclude", locationPrivacy: "broad" };

async function fixture() {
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
    client = new Client({ name: "hosted-upload-terms-test", version: "1.0.0" }),
    [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { stories, sessions, client };
}

/** The result's text block parsed, and its structured content: a client may read either. */
async function created(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError).not.toBe(true);
  return {
    text: JSON.parse((response.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>,
    data: response.structuredContent as Record<string, unknown>,
  };
}

// @verifies DES-WEB-MCP, DES-WEB-SESSION, ARCH-WEB-STORY, REQ-WEB-02
describe("BUI-2941: the plugin flow shows the upload terms it records consent to", () => {
  it("BUI-2941 R1: create_story asks the owner to agree to the upload terms, word for word, before it is called", async () => {
    const { client } = await fixture(),
      tool = (await client.listTools()).tools.find(entry => entry.name === "create_story");
    expect(tool?.description).toContain(`"${uploadConsentText}"`);
    expect(tool?.description).toMatch(/before you call it, show the owner/i);
    expect(tool?.description).toMatch(/only after they agree/i);
  });

  it("BUI-2941 R1: create_story returns the upload terms of the consent version it records", async () => {
    const { client, sessions, stories } = await fixture(),
      result = await created(client, "create_story", story),
      session = await stories.requireSession(await sessions.secretFor(owner));
    expect(session.uploadConsentVersion).toBe(currentDisclosureVersion);
    expect(result.data).toMatchObject({ title: story.title, status: "uploading", uploadTerms: uploadConsentText });
    expect(result.text.uploadTerms).toBe(uploadConsentText);
  });

  it("BUI-2941 R1: create_story run through run_tool returns the upload terms too", async () => {
    const { client } = await fixture(),
      result = await created(client, "run_tool", { tool: "create_story", arguments: story });
    expect(result.data.uploadTerms).toBe(uploadConsentText);
    expect(result.text.uploadTerms).toBe(uploadConsentText);
  });
});
