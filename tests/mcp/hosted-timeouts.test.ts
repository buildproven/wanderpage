// BUI-2338: every hosted /api/mcp request ends well before the 300 s function timeout. A `subscriptions/listen` stream, a stalled
// JWKS fetch, a stalled Neon query and a tool that never answers each end under the request budget with an error that names the cause,
// and each request logs its JSON-RPC method, status and duration.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { neonConfig } from "@neondatabase/serverless";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTVerifyGetKey } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { clearStoryServiceForTests } from "@/lib/web/runtime";
import { StoryService } from "@/lib/web/story-service";
import { boundedNeon, NEON_QUERY_TIMEOUT_MS, NeonQueryTimeoutError, withQueryDeadline } from "@/lib/web/neon-repository";
import {
  boundedBody,
  createHostedMcpHandler,
  JWKS_BUDGET_MS,
  MCP_REQUEST_BUDGET_MS,
  type HostedDependencies,
  type McpRequestLog,
} from "@/app/api/mcp/_hosted/http";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { hostedDependencies } from "@/app/api/mcp/_hosted/runtime";

/** The card's limit: each hosted request sends its response and ends in under 10 seconds. */
const LIMIT_MS = 10_000;

const origin = "https://wander.test",
  owner = "owner-login",
  env = {
    WANDERPAGE_OAUTH_ISSUER: origin,
    WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks`,
    WANDERPAGE_OWNER_SUBJECT: owner,
  },
  /** A connection string neon() accepts, built from parts so no credential-like literal sits in the file. */
  databaseUrl = `postgresql://reader:${"x".repeat(8)}@ep-stalled.db.test/wander`,
  modern = "2026-07-28";

let signingKey: CryptoKey, keys: JWTVerifyGetKey;
const savedFetchFunction: unknown = neonConfig.fetchFunction;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  signingKey = pair.privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "test-key", alg: "ES256" }] });
});

afterEach(() => {
  neonConfig.fetchFunction = savedFetchFunction;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearStoryServiceForTests();
});

function mint(subject = owner) {
  return new SignJWT({ scope: "mcp", client_id: "client-1" })
    .setProtectedHeader({ alg: "ES256", kid: "test-key", typ: "at+jwt" })
    .setIssuer(origin)
    .setAudience(`${origin}/api/mcp`)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

function memoryDependencies(): HostedDependencies {
  const repository = new MemoryStoryRepository(),
    stories = new StoryService(
      repository,
      { start: async () => ({ workflowRunId: "workflow" }) },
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
  return { stories, sessions };
}

/** A fetch that never answers until its signal aborts, like a socket the far end never replies on. */
function stalledFetch(_input: unknown, init?: RequestInit) {
  return new Promise<Response>((_, reject) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/** One raw JSON-RPC POST, in the 2026-07-28 shape when `revision` is modern, else the 2025 shape. */
function rpcRequest(bearer: string | undefined, method: string, params: Record<string, unknown> = {}, revision?: string) {
  const meta = revision
    ? {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": revision,
          "io.modelcontextprotocol/clientInfo": { name: "budget-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }
    : {};
  return new Request(`${origin}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(revision ? { "mcp-protocol-version": revision, "mcp-method": method } : {}),
      ...(revision && typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params: { ...params, ...meta } }),
  });
}

/** Sends one request and reads the whole response body; rejects when the body is still open after `limitMs`. */
async function timed(handle: (request: Request) => Promise<Response>, request: Request, limitMs = LIMIT_MS) {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the response did not end within ${limitMs} ms`)), limitMs);
  });
  try {
    const response = await Promise.race([handle(request), limit]),
      body = await Promise.race([response.text(), limit]);
    return { status: response.status, body, elapsedMs: performance.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/** The last JSON-RPC message of a JSON body or an SSE stream. */
function lastMessage(body: string): unknown {
  const events = body
    .split("\n")
    .filter(line => line.startsWith("data: "))
    .map(line => line.slice("data: ".length));
  return JSON.parse(events.at(-1) ?? body);
}

async function httpClient(handle: (request: Request) => Promise<Response>, bearer: string, revision?: string) {
  const client = new Client(
      { name: "budget-test", version: "1.0.0" },
      revision ? { versionNegotiation: { mode: { pin: revision } } } : undefined
    ),
    transport = new StreamableHTTPClientTransport(new URL(`${origin}/api/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
      fetch: (input, init) => handle(new Request(input, init)),
    });
  await client.connect(transport);
  return client;
}

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-WEB-09
describe("BUI-2338 R1: every hosted MCP request ends under the budget", () => {
  it("BUI-2338 R1: the request budget and its parts sit well under the 10 s limit", () => {
    expect(MCP_REQUEST_BUDGET_MS).toBeLessThan(LIMIT_MS);
    expect(JWKS_BUDGET_MS).toBeLessThan(MCP_REQUEST_BUDGET_MS);
    expect(NEON_QUERY_TIMEOUT_MS).toBeLessThan(MCP_REQUEST_BUDGET_MS);
  });

  it("BUI-2338 R1: a subscriptions/listen stream ends at once, since a serverless instance has no change events to send", async () => {
    const handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: () => undefined }),
      request = rpcRequest(
        await mint(),
        "subscriptions/listen",
        { notifications: { resourcesListChanged: true, toolsListChanged: true } },
        modern
      ),
      result = await timed(handle, request, 2_000);
    expect(result.status).toBe(200);
    expect(result.body).toContain("notifications/subscriptions/acknowledged");
    expect(result.body).toContain('"notifications":{}');
    expect(result.body).toContain('"resultType":"complete"');
  });

  it("BUI-2338 R1: initialize, tools/list and a tool call each end under the budget (2025 and 2026-07-28 clients)", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: entry => entries.push(entry) }),
      bearer = await mint();
    for (const revision of [undefined, modern]) {
      const started = performance.now(),
        client = await httpClient(handle, bearer, revision);
      await client.listTools();
      const called = await client.callTool({ name: "list_stories", arguments: {} });
      expect(called.isError).toBeFalsy();
      await client.close();
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    }
    const methods = entries.map(entry => entry.rpcMethod);
    expect(methods).toContain("initialize");
    expect(methods).toContain("tools/list");
    expect(methods).toContain("tools/call");
    for (const entry of entries) expect(entry.durationMs).toBeLessThan(LIMIT_MS);
  });

  // The 2025 transport answers a tool call over an SSE stream at once, so the budget ends that stream with an error event; the
  // 2026-07-28 transport answers with one JSON body, so the budget answers 504 before any response has started.
  it.each([
    { era: "2025", revision: undefined, status: 200 },
    { era: "2026-07-28", revision: modern, status: 504 },
  ])(
    "BUI-2338 R1: a tool that never answers is stopped at the request budget with an error naming the call ($era)",
    async ({ revision, status }) => {
      const dependencies = memoryDependencies();
      vi.spyOn(dependencies.sessions, "secretFor").mockImplementation(() => new Promise<string>(() => undefined));
      const entries: McpRequestLog[] = [],
        handle = createHostedMcpHandler({
          env,
          keys,
          dependencies: () => dependencies,
          requestBudgetMs: 200,
          log: entry => entries.push(entry),
        }),
        result = await timed(handle, rpcRequest(await mint(), "tools/call", { name: "list_stories", arguments: {} }, revision), 2_000);
      expect(result.status, result.body).toBe(status);
      const answer = lastMessage(result.body) as { id: number; error: { message: string } };
      expect(answer.id).toBe(7);
      expect(answer.error.message).toContain("tools/call list_stories");
      expect(answer.error.message).toContain("0.2 s");
      expect(entries).toEqual([
        expect.objectContaining({ rpcMethod: "tools/call", tool: "list_stories", status, outcome: "budget_exceeded" }),
      ]);
    }
  );

  it("BUI-2338 R1: a streamed answer still open at the budget gets a named error frame and closes", async () => {
    const encoder = new TextEncoder(),
      upstreamCancelled = vi.fn(),
      upstream = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n'));
          },
          cancel: upstreamCancelled,
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      ),
      deadline = new AbortController(),
      ended = vi.fn(),
      bounded = boundedBody(upstream, { deadline: deadline.signal, id: 7, label: "tools/call publish", budgetMs: 9_000, onEnd: ended }),
      text = bounded.text();
    setTimeout(() => deadline.abort(), 20);
    const body = await text;
    expect(body).toContain("notifications/progress");
    expect(body).toContain('"id":7');
    expect(body).toContain("tools/call publish");
    expect(upstreamCancelled).toHaveBeenCalled();
    expect(ended).toHaveBeenCalledWith("budget_exceeded");
  });
});

// @verifies DES-WEB-MCP, DES-WEB-STORE, REQ-WEB-09
describe("BUI-2338 R2: a stalled JWKS fetch or Neon query is a named error, not a function timeout", () => {
  it("BUI-2338 R2: a key set that never answers is a 504 naming the JWKS, under budget", async () => {
    const stalledKeys: JWTVerifyGetKey = () => new Promise(() => undefined),
      entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({
        env,
        keys: stalledKeys,
        jwksBudgetMs: 100,
        dependencies: memoryDependencies,
        log: entry => entries.push(entry),
      }),
      result = await timed(handle, rpcRequest(await mint(), "tools/list"), 2_000);
    expect(result.status).toBe(504);
    expect(result.body).toContain("JWKS");
    expect(result.body).toContain("did not answer within 0.1 s");
    expect(entries).toEqual([expect.objectContaining({ rpcMethod: "tools/list", status: 504, outcome: "jwks_timeout" })]);
  });

  it("BUI-2338 R2: the production JWKS fetch stalled on the network is a 504 naming the JWKS within the default budget", async () => {
    vi.stubGlobal("fetch", stalledFetch);
    const handle = createHostedMcpHandler({
        env: { ...env, WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks-stalled` },
        dependencies: memoryDependencies,
        log: () => undefined,
      }),
      result = await timed(handle, rpcRequest(await mint(), "tools/list"));
    expect(result.status).toBe(504);
    expect(result.body).toContain("JWKS");
    expect(result.elapsedMs).toBeLessThan(LIMIT_MS);
  }, 15_000);

  it("BUI-2338 R2: a Neon query that never answers fails with a NeonQueryTimeoutError and aborts its fetch", async () => {
    let seen: AbortSignal | undefined;
    const sql = withQueryDeadline(signal => {
      seen = signal;
      return () => new Promise<Record<string, unknown>[]>(() => undefined);
    }, 50);
    await expect(sql`SELECT 1`).rejects.toThrow(NeonQueryTimeoutError);
    await expect(sql`SELECT 1`).rejects.toThrow("Neon query did not answer within 0.05 s");
    expect(seen?.aborted).toBe(true);
  });

  it("BUI-2338 R2: a Neon query that answers in time returns its rows", async () => {
    const sql = withQueryDeadline(() => async () => [{ id: 1 }], 1_000);
    await expect(sql`SELECT 1`).resolves.toEqual([{ id: 1 }]);
  });

  it("BUI-2338 R2: a Neon query that fails as it is built throws its own error and leaves no deadline to reject later", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const sql = withQueryDeadline(() => {
        throw new Error("bad connection string");
      }, 10);
      expect(() => sql`SELECT 1`).toThrow("bad connection string");
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("BUI-2338 R2: boundedNeon stops a real neon() query whose HTTP fetch stalls", async () => {
    neonConfig.fetchFunction = stalledFetch;
    const sql = boundedNeon(databaseUrl, 50);
    await expect(sql`SELECT 1`).rejects.toThrow(NeonQueryTimeoutError);
  });

  it("BUI-2338 R2: with production wiring, a stalled Neon query makes the tool call answer an error naming Neon, under budget", async () => {
    vi.stubEnv("DATABASE_URL", databaseUrl);
    vi.stubEnv("WANDERPAGE_SESSION_PEPPER", "p".repeat(32));
    neonConfig.fetchFunction = stalledFetch;
    const productionEnv = { ...env, DATABASE_URL: databaseUrl, WANDERPAGE_SESSION_PEPPER: "p".repeat(32) },
      handle = createHostedMcpHandler({
        env: productionEnv,
        keys,
        dependencies: () => hostedDependencies(productionEnv),
        log: () => undefined,
      }),
      result = await timed(handle, rpcRequest(await mint(), "tools/call", { name: "list_stories", arguments: {} }));
    expect(result.status).toBe(200);
    expect(result.body).toContain('"isError":true');
    expect(result.body).toContain("Neon query did not answer within");
    expect(result.elapsedMs).toBeLessThan(LIMIT_MS);
  }, 15_000);
});

// @verifies DES-WEB-MCP, REQ-WEB-09
describe("BUI-2338 R3: each hosted MCP request logs its method, status and duration", () => {
  it("BUI-2338 R3: logs the JSON-RPC method, tool, status and duration of an answered request", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: entry => entries.push(entry) });
    await timed(handle, rpcRequest(await mint(), "tools/call", { name: "list_stories", arguments: {} }));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      route: "/api/mcp",
      httpMethod: "POST",
      rpcMethod: "tools/call",
      tool: "list_stories",
      status: 200,
      outcome: "answered",
    });
    expect(entries[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("BUI-2338 R3: logs a refused request (no token) with its status", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: entry => entries.push(entry) });
    await timed(handle, rpcRequest(undefined, "tools/list"));
    expect(entries).toEqual([expect.objectContaining({ rpcMethod: "tools/list", status: 401, outcome: "answered" })]);
  });

  it("BUI-2338 R3: logs a GET with no JSON-RPC body by its HTTP method alone", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: entry => entries.push(entry) }),
      request = new Request(`${origin}/api/mcp`, { headers: { authorization: `Bearer ${await mint()}`, accept: "text/event-stream" } });
    const result = await timed(handle, request);
    expect(entries).toEqual([expect.objectContaining({ httpMethod: "GET", rpcMethod: undefined, status: result.status })]);
  });

  it("BUI-2338 R3: by default writes one JSON line per request to the log, with no token in it", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined),
      handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies }),
      bearer = await mint();
    await timed(handle, rpcRequest(bearer, "tools/list"));
    expect(info).toHaveBeenCalledTimes(1);
    const line = String(info.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({ event: "mcp_request", rpcMethod: "tools/list", status: 200 });
    expect(line).not.toContain(bearer);
  });
});

/**
 * A Request from another realm, as Next.js hands the route in production: brand checks fail, so `new Request(foreign)` turns it
 * into the string "[object Request]" and throws "Failed to parse URL" (BUI-2338 production 500).
 */
function foreignRealm(request: Request): Request {
  return new Proxy(request, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

describe("BUI-2338: a Request from another realm", () => {
  it("answers 401 without a token, not a 500", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: entry => entries.push(entry) });

    const response = await handle(foreignRealm(rpcRequest(undefined, "tools/list")));

    expect(response.status).toBe(401);
    await response.text();
    expect(entries.at(-1)).toMatchObject({ rpcMethod: "tools/list", status: 401 });
  });

  it("serves tools/list for a signed-in owner", async () => {
    const handle = createHostedMcpHandler({ env, keys, dependencies: memoryDependencies, log: () => undefined });

    const response = await handle(foreignRealm(rpcRequest(await mint(), "tools/list")));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("list_stories");
  });
});

describe("BUI-2338: a request body that stalls", () => {
  it("ends at the request budget with the budget error and one log line", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({
        env,
        keys,
        dependencies: memoryDependencies,
        requestBudgetMs: 200,
        log: entry => entries.push(entry),
      }),
      stalled = new ReadableStream<Uint8Array>({ start() {} }),
      request = new Request(`${origin}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: stalled,
        duplex: "half",
      } as RequestInit);

    const { status } = await timed(handle, foreignRealm(request), 2_000);

    expect(status).toBeGreaterThanOrEqual(500);
    expect(entries.at(-1)).toMatchObject({ outcome: "budget_exceeded" });
  });
});
