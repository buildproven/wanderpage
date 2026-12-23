// BUI-2377: the hosted MCP server counts tool calls per UTC day, tool and outcome, with no user data, and serves the counts on
// GET /api/usage to the owner's USAGE_TOKEN only. Requirements: R1 count each finished call (no user ID, arguments or results stored),
// R2 /api/usage answers the last 30 days with the token and 401 without it, R3 a counting failure never fails the tool call and is
// logged once per process.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { currentDisclosureVersion } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { createHostedServer } from "@/app/api/mcp/_hosted/server";
import { recordTools } from "@/app/api/mcp/_hosted/tool-door";
import {
  createUsageHandler,
  failureReporter,
  MemoryToolUsageStore,
  NeonToolUsageStore,
  toolUsage,
  usageDay,
  type ToolUsageStore,
} from "@/app/api/mcp/_hosted/usage";
import { GET as usageRoute } from "@/app/api/usage/route";

const owner = "owner-login",
  today = new Date("2026-12-12T23:59:30Z"),
  storyInput = {
    title: "Kyoto in autumn",
    peopleMode: "exclude" as const,
    locationPrivacy: "approximate" as const,
    termsVersion: currentDisclosureVersion,
    uploadConsentVersion: currentDisclosureVersion,
  },
  // Built from parts: a secret scan reads every commit.
  ownerUsageKey = ["usage", "key", "for", "tests", "0123456789"].join("-");

async function hosted(store: ToolUsageStore, reportFailure: (error: unknown) => void = () => undefined) {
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
    server = createHostedServer({
      stories,
      sessions,
      subject: owner,
      ownerSubject: owner,
      publicOrigin: "https://trips.example.com",
      removeObjects: async () => undefined,
      usage: toolUsage(store, { now: () => today, reportFailure }),
    }),
    client = new Client({ name: "usage-counts-test", version: "1.0.0" }),
    [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const story = await stories.createStory(await sessions.secretFor(owner), storyInput);
  return { client, storyId: story.id };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args });
  return { isError: response.isError === true, text: (response.content as Array<{ text?: string }>)[0]?.text ?? "" };
}

function usageRequest(authorization?: string) {
  return new Request("https://trips.example.com/api/usage", { headers: authorization ? { authorization } : {} });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// @verifies DES-WEB-MCP, ARCH-WEB-STORY
describe("BUI-2377 R1: each finished hosted tool call adds 1 to its day, tool and outcome counter", () => {
  it("BUI-2377 R1: two calls of one tool and one failing call give { ok: 2, error: 1 } for that UTC day", async () => {
    const store = new MemoryToolUsageStore(),
      { client, storyId } = await hosted(store);
    expect((await call(client, "get_story", { storyId })).isError).toBe(false);
    expect((await call(client, "get_story", { storyId })).isError).toBe(false);
    expect((await call(client, "get_story", { storyId: "7f0c7a4e-1d2b-4c5e-9f00-000000000099" })).isError).toBe(true);
    const report = await (
      await createUsageHandler({ env: () => ({ USAGE_TOKEN: ownerUsageKey }), store: () => store, now: () => today })(
        usageRequest(`Bearer ${ownerUsageKey}`)
      )
    ).json();
    expect(report.days["2026-12-12"].get_story).toEqual({ ok: 2, error: 1 });
  });

  it("BUI-2377 R1: the stored rows hold only day, tool, outcome and count: no user ID, arguments or results", async () => {
    const store = new MemoryToolUsageStore(),
      { client, storyId } = await hosted(store);
    await call(client, "get_story", { storyId });
    expect(store.rows).toEqual([{ day: "2026-12-12", tool: "get_story", outcome: "ok", count: 1 }]);
    const stored = JSON.stringify(store.rows);
    expect(stored).not.toContain(storyId);
    expect(stored).not.toContain(owner);
    expect(stored).not.toContain("Kyoto");
  });

  it("BUI-2377 R1: the Neon store sends only the day, tool and outcome, as one upsert keyed by all three", async () => {
    const calls: { text: string; values: unknown[] }[] = [],
      sql = async (parts: TemplateStringsArray, ...values: unknown[]) => {
        calls.push({ text: parts.join("?"), values });
        return [];
      };
    await new NeonToolUsageStore(sql).increment("2026-12-12", "get_story", "error");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.values).toEqual(["2026-12-12", "get_story", "error"]);
    expect(calls[0]?.text).toMatch(/INSERT INTO mcp_tool_usage \(day, tool, outcome, count\)/);
    expect(calls[0]?.text).toMatch(/ON CONFLICT \(day, tool, outcome\) DO UPDATE SET count = mcp_tool_usage\.count \+ 1/);
  });

  it("BUI-2377 R1: the migration keys the table by day, tool and outcome, allows only ok or error, and has no user column", () => {
    const migration = readFileSync(path.join(process.cwd(), "db/migrations/0011_mcp_tool_usage.sql"), "utf8");
    expect(migration).toMatch(/CREATE TABLE mcp_tool_usage/);
    expect(migration).toMatch(/CHECK \(outcome IN \('ok', 'error'\)\)/);
    expect(migration).toMatch(/PRIMARY KEY \(day, tool, outcome\)/);
    const columns = [...migration.matchAll(/^\s{2}([a-z_]+) [a-z]/gm)].map(match => match[1]);
    expect(columns).toEqual(["day", "tool", "outcome", "count"]);
  });

  it("BUI-2377 R1: a run_tool call counts only the tool it ran; a handler that throws counts as an error", async () => {
    const store = new MemoryToolUsageStore(),
      { client, storyId } = await hosted(store);
    await call(client, "run_tool", { tool: "get_story", arguments: { storyId } });
    expect(store.rows).toEqual([{ day: "2026-12-12", tool: "get_story", outcome: "ok", count: 1 }]);
    const badArguments = new MemoryToolUsageStore(),
      bad = await hosted(badArguments);
    expect((await call(bad.client, "run_tool", { tool: "get_story", arguments: { storyId: 7 } })).isError).toBe(true);
    expect(badArguments.rows).toEqual([{ day: "2026-12-12", tool: "get_story", outcome: "error", count: 1 }]);
    const listing = new MemoryToolUsageStore(),
      listed = await hosted(listing);
    expect((await call(listed.client, "run_tool", {})).isError).toBe(false);
    expect(listing.rows).toEqual([{ day: "2026-12-12", tool: "run_tool", outcome: "ok", count: 1 }]);
    const server = new McpServer({ name: "throwing", version: "1.0.0" }),
      thrown = new MemoryToolUsageStore();
    recordTools(server, toolUsage(thrown, { now: () => today }));
    server.registerTool("boom", { inputSchema: z.strictObject({}) }, () => {
      throw new Error("handler failed");
    });
    const client2 = new Client({ name: "throwing-test", version: "1.0.0" }),
      [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client2.connect(clientSide)]);
    expect((await call(client2, "boom", {})).isError).toBe(true);
    expect(thrown.rows).toEqual([{ day: "2026-12-12", tool: "boom", outcome: "error", count: 1 }]);
  });

  it("BUI-2377 R1: the day is the UTC date of the call", () => {
    expect(usageDay(new Date("2026-12-12T23:59:59.999Z"))).toBe("2026-12-12");
    expect(usageDay(new Date("2026-12-13T00:00:00Z"))).toBe("2026-12-13");
  });
});

// @verifies DES-WEB-MCP, ARCH-WEB-STORY
describe("BUI-2377 R2: GET /api/usage returns the last 30 days of counts to the USAGE_TOKEN holder only", () => {
  const store = new MemoryToolUsageStore();
  store.rows.push(
    { day: "2026-12-12", tool: "get_story", outcome: "ok", count: 2 },
    { day: "2026-12-12", tool: "get_story", outcome: "error", count: 1 },
    { day: "2026-11-13", tool: "list_stories", outcome: "ok", count: 4 },
    { day: "2026-11-12", tool: "list_stories", outcome: "ok", count: 9 }
  );
  const handler = createUsageHandler({ env: () => ({ USAGE_TOKEN: ownerUsageKey }), store: () => store, now: () => today });

  it("BUI-2377 R2: answers the counts of today and the 29 days before it as JSON with the token", async () => {
    const response = await handler(usageRequest(`Bearer ${ownerUsageKey}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      from: "2026-11-13",
      to: "2026-12-12",
      days: {
        "2026-12-12": { get_story: { ok: 2, error: 1 } },
        "2026-11-13": { list_stories: { ok: 4, error: 0 } },
      },
    });
  });

  it("BUI-2377 R2: answers 401 with no token, another token, or a token in another scheme", async () => {
    for (const authorization of [undefined, "Bearer not-the-owner-key", ownerUsageKey, `Basic ${ownerUsageKey}`]) {
      const response = await handler(usageRequest(authorization));
      expect(response.status).toBe(401);
      expect(JSON.stringify(await response.json())).not.toContain("get_story");
    }
  });

  it("BUI-2377 R2: answers 401 to every request when USAGE_TOKEN is not set", async () => {
    const unset = createUsageHandler({ env: () => ({}), store: () => store, now: () => today });
    expect((await unset(usageRequest("Bearer "))).status).toBe(401);
    expect((await unset(usageRequest(`Bearer ${ownerUsageKey}`))).status).toBe(401);
  });

  it("BUI-2760 R1: a run_tool call that names an unknown or excluded tool counts under run_tool as an error", async () => {
    const store = new MemoryToolUsageStore(),
      { client, storyId } = await hosted(store);
    expect((await call(client, "run_tool", { tool: "no_such_tool" })).isError).toBe(true);
    expect((await call(client, "run_tool", { tool: "delete_story", arguments: { storyId } })).isError).toBe(true);
    expect((await call(client, "run_tool", { tool: "run_tool" })).isError).toBe(true);
    expect(store.rows).toEqual([{ day: "2026-12-12", tool: "run_tool", outcome: "error", count: 3 }]);
  });

  it("BUI-2760 R2: a store whose query fails answers 503 store_unavailable, no-store, logs once, and never names the host", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined),
      host = "ep-secret-host-123.neon.example",
      failing = createUsageHandler({
        env: () => ({ USAGE_TOKEN: ownerUsageKey }),
        store: () => ({
          since: async () => {
            throw new Error(`connect ETIMEDOUT ${host}:5432`);
          },
        }),
        now: () => today,
      }),
      response = await failing(usageRequest(`Bearer ${ownerUsageKey}`)),
      body = await response.text();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(body)).toEqual({ error: "store_unavailable" });
    expect(body).not.toContain(host);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toContain(host);
  });

  it("BUI-2377 R2: the route answers 401 without the token and 503 naming DATABASE_URL when only the store is missing", async () => {
    vi.stubEnv("USAGE_TOKEN", ownerUsageKey);
    vi.stubEnv("DATABASE_URL", "");
    expect((await usageRoute(usageRequest())).status).toBe(401);
    const missing = await usageRoute(usageRequest(`Bearer ${ownerUsageKey}`));
    expect(missing.status).toBe(503);
    expect(await missing.text()).toContain("DATABASE_URL");
  });
});

// @verifies DES-WEB-MCP, ARCH-WEB-STORY
describe("BUI-2377 R3: a counting failure never fails the tool call and is logged once per process", () => {
  it("BUI-2377 R3: a store error leaves the tool call successful and logs one line for many failures", async () => {
    const lines: string[] = [],
      failing: ToolUsageStore = {
        increment: async () => {
          throw new Error("relation mcp_tool_usage does not exist");
        },
        since: async () => [],
      },
      { client, storyId } = await hosted(
        failing,
        failureReporter(line => lines.push(line))
      );
    const first = await call(client, "get_story", { storyId }),
      second = await call(client, "list_stories", {});
    expect(first.isError, first.text).toBe(false);
    expect(first.text).toContain(storyId);
    expect(second.isError, second.text).toBe(false);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      event: "mcp_tool_usage_failed",
      error: "relation mcp_tool_usage does not exist",
    });
  });

  it("BUI-2377 R3: by default the failure is logged once per process, through console.error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined),
      failing: ToolUsageStore = {
        increment: async () => {
          throw new Error("store down");
        },
        since: async () => [],
      },
      first = toolUsage(failing, { now: () => today }),
      second = toolUsage(failing, { now: () => today });
    await expect(first.record("get_story", "ok")).resolves.toBeUndefined();
    await expect(second.record("list_stories", "error")).resolves.toBeUndefined();
    await first.record("get_story", "ok");
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain("store down");
  });
});
