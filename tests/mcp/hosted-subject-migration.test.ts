import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { currentDisclosureVersion } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { createHostedMcpHandler } from "@/app/api/mcp/_hosted/http";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";

const origin = "https://wander.test",
  // A login the way the owner's binding holds it: the subject bound before mcp-oauth 0.3.0 made open-mode subjects `github:<id>`.
  boundLogin = "bound-login",
  ownerId = "github:583231",
  openEnv = {
    WANDERPAGE_OAUTH_ISSUER: origin,
    WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks`,
    WANDERPAGE_SIGNUP: "open",
  };

let signingKey: CryptoKey, keys: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  signingKey = pair.privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "test-key", alg: "ES256" }] });
});

function mint(subject: string) {
  return new SignJWT({ scope: "mcp", client_id: "client-1" })
    .setProtectedHeader({ alg: "ES256", kid: "test-key", typ: "at+jwt" })
    .setIssuer(origin)
    .setAudience(`${origin}/api/mcp`)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

function services() {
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
  return { repository, stories, sessions };
}

async function httpClient(handle: (request: Request) => Promise<Response>, subject: string) {
  const bearer = await mint(subject),
    client = new Client({ name: "subject-migration-test", version: "1.0.0" }),
    transport = new StreamableHTTPClientTransport(new URL(`${origin}/api/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
      fetch: (input, init) => handle(new Request(input, init)),
    });
  await client.connect(transport);
  return client;
}

async function listedIds(client: Client) {
  const response = await client.callTool({ name: "list_stories", arguments: {} });
  expect(response.isError).not.toBe(true);
  return ((response.structuredContent as { stories: Array<{ id: string }> }).stories ?? []).map(story => story.id);
}

/** An owner session bound under a login, with one story, the way production holds it before the switch to `github:<id>` subjects. */
async function ownerWithStory(context: ReturnType<typeof services>, login: string) {
  const secret = await context.sessions.secretFor(login),
    story = await context.stories.createStory(secret, {
      title: `Trip of ${login}`,
      peopleMode: "exclude",
      locationPrivacy: "broad",
      termsVersion: currentDisclosureVersion,
      uploadConsentVersion: currentDisclosureVersion,
    });
  return story.id;
}

function handler(context: ReturnType<typeof services>, env: Record<string, string | undefined>) {
  return createHostedMcpHandler({ env, keys, dependencies: () => ({ stories: context.stories, sessions: context.sessions }) });
}

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-WEB-01
describe("hosted MCP owner bindings after mcp-oauth 0.3.0 (BUI-2456)", () => {
  it("BUI-2456 R1: a github:<id> token listed in WANDERPAGE_LEGACY_SUBJECTS keeps the session and stories bound under the login", async () => {
    const context = services(),
      storyId = await ownerWithStory(context, boundLogin),
      client = await httpClient(handler(context, { ...openEnv, WANDERPAGE_LEGACY_SUBJECTS: `${ownerId}=${boundLogin}` }), ownerId);
    expect(await listedIds(client)).toEqual([storyId]);
    await client.close();
  });

  it("BUI-2456 R1: without the setting, the same github:<id> token gets a fresh session and sees none of the login's stories", async () => {
    const context = services();
    await ownerWithStory(context, boundLogin);
    const client = await httpClient(handler(context, openEnv), ownerId);
    expect(await listedIds(client)).toEqual([]);
    await client.close();
  });

  it("BUI-2456 R2: an id that is not listed gets its own session, never another account's", async () => {
    const context = services(),
      storyId = await ownerWithStory(context, boundLogin),
      env = { ...openEnv, WANDERPAGE_LEGACY_SUBJECTS: `${ownerId}=${boundLogin}` },
      other = await httpClient(handler(context, env), "github:999"),
      owner = await httpClient(handler(context, env), ownerId);
    expect(await listedIds(other)).toEqual([]);
    expect(await listedIds(owner)).toEqual([storyId]);
    await Promise.all([other.close(), owner.close()]);
  });

  it("BUI-2456 R3: several entries each map their own id, and spaces around entries are ignored", async () => {
    const context = services(),
      first = await ownerWithStory(context, "first-login"),
      second = await ownerWithStory(context, "second-login"),
      handle = handler(context, { ...openEnv, WANDERPAGE_LEGACY_SUBJECTS: ` github:1 = first-login , github:2=second-login ` }),
      one = await httpClient(handle, "github:1"),
      two = await httpClient(handle, "github:2");
    expect(await listedIds(one)).toEqual([first]);
    expect(await listedIds(two)).toEqual([second]);
    await Promise.all([one.close(), two.close()]);
  });

  it("BUI-2456 R4: an entry whose key is not github:<id> is ignored, so a login subject is never mapped onto another login's session", async () => {
    const context = services(),
      storyId = await ownerWithStory(context, boundLogin),
      handle = handler(context, {
        ...openEnv,
        WANDERPAGE_LEGACY_SUBJECTS: `mallory=${boundLogin},github:abc=${boundLogin},github:0=${boundLogin},github:=${boundLogin},github:7=`,
      });
    for (const subject of ["mallory", "github:abc", "github:0", "github:", "github:7"]) {
      const client = await httpClient(handle, subject);
      expect(await listedIds(client), subject).not.toContain(storyId);
      await client.close();
    }
  });

  it("BUI-2456 R5: the setting maps nothing outside open mode", async () => {
    const context = services(),
      storyId = await ownerWithStory(context, boundLogin),
      env = {
        ...openEnv,
        WANDERPAGE_SIGNUP: undefined,
        WANDERPAGE_OWNER_SUBJECT: boundLogin,
        WANDERPAGE_LEGACY_SUBJECTS: `${ownerId}=${boundLogin}`,
      },
      response = await handler(
        context,
        env
      )(
        new Request(`${origin}/api/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${await mint(ownerId)}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        })
      );
    expect(storyId).toBeDefined();
    expect(response.status).toBe(403);
  });
});
