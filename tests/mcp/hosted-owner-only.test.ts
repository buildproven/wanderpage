import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseDocument } from "../../scripts/trace-model";
import { currentDisclosureVersion } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { createHostedMcpHandler } from "@/app/api/mcp/_hosted/http";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { repoRoot } from "../helpers/workspace";

const origin = "https://wander.test",
  owner = "owner-login",
  env = {
    WANDERPAGE_OAUTH_ISSUER: origin,
    WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks`,
    WANDERPAGE_OWNER_SUBJECT: owner,
  },
  openEnv = { WANDERPAGE_OAUTH_ISSUER: origin, WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks`, WANDERPAGE_SIGNUP: "open" };

let signingKey: CryptoKey, keys: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  signingKey = pair.privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "test-key", alg: "ES256" }] });
});

const mint = (subject: string) =>
  new SignJWT({ scope: "mcp", client_id: "client-1" })
    .setProtectedHeader({ alg: "ES256", kid: "test-key", typ: "at+jwt" })
    .setIssuer(origin)
    .setAudience(`${origin}/api/mcp`)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);

function fixture(settings: Record<string, string> = env) {
  const repository = new MemoryStoryRepository(),
    stories = new StoryService(
      repository,
      { start: async () => ({ workflowRunId: "workflow" }) },
      undefined,
      value => `hash:${value}`,
      () => ({ enabled: true, dailyLimit: 25 })
    ),
    sessions = new HostedOwnerSessions({
      service: stories,
      repository,
      bindings: new MemoryOwnerBindingStore(),
      key: "k".repeat(40),
      hashSecret: value => `hash:${value}`,
    }),
    handle = createHostedMcpHandler({ env: settings, keys, dependencies: () => ({ stories, sessions }) });
  return { stories, sessions, handle };
}

const listRequest = (authorization?: string) =>
  new Request(`${origin}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

const readDoc = (name: string) => readFile(join(repoRoot, "docs", name), "utf8");

// @verifies REQ-WEB-12, ARCH-WEB-MCP, DES-WEB-MCP
describe("BUI-2761 hosted MCP entry admits only allowed subjects (REQ-WEB-12)", () => {
  it("R1: no token and a forged token are both a 401 that names the protected-resource metadata", async () => {
    const { handle } = fixture(),
      other = await generateKeyPair("ES256"),
      forged = await new SignJWT({})
        .setProtectedHeader({ alg: "ES256", kid: "test-key" })
        .setIssuer(origin)
        .setAudience(`${origin}/api/mcp`)
        .setSubject(owner)
        .setExpirationTime("5m")
        .sign(other.privateKey),
      expected = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
    for (const response of [await handle(listRequest()), await handle(listRequest(`Bearer ${forged}`))]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(expected);
    }
  });

  it("R1 (signup unset): a valid token for another subject is a 403 and binds no owner session", async () => {
    const { handle, sessions } = fixture(),
      binding = vi.spyOn(sessions, "secretFor"),
      response = await handle(listRequest(`Bearer ${await mint("someone-else")}`));
    expect(response.status).toBe(403);
    expect(binding).not.toHaveBeenCalled();
  });

  it("R1 (signup unset): a missing owner setting is a 503 that names it, even for a valid token", async () => {
    const { handle } = fixture({ WANDERPAGE_OAUTH_ISSUER: origin, WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks` }),
      response = await handle(listRequest(`Bearer ${await mint(owner)}`));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ missing: ["WANDERPAGE_OWNER_SUBJECT"] });
  });

  it("R1 (signup=owner): another subject is a 403 exactly as when signup is unset", async () => {
    const { handle } = fixture({ ...env, WANDERPAGE_SIGNUP: "owner" });
    expect((await handle(listRequest(`Bearer ${await mint("someone-else")}`))).status).toBe(403);
    expect((await handle(listRequest(`Bearer ${await mint(owner)}`))).status).toBe(200);
  });

  it("R1 (signup=open): every named subject is admitted with no owner setting, and a token with no subject is a 401", async () => {
    const { handle } = fixture(openEnv),
      noSubject = await new SignJWT({ scope: "mcp", client_id: "client-1" })
        .setProtectedHeader({ alg: "ES256", kid: "test-key", typ: "at+jwt" })
        .setIssuer(origin)
        .setAudience(`${origin}/api/mcp`)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(signingKey);
    expect((await handle(listRequest(`Bearer ${await mint("someone-else")}`))).status).toBe(200);
    expect((await handle(listRequest())).status).toBe(401);
    const refused = await handle(listRequest(`Bearer ${noSubject}`));
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`);
  });

  it("R1: an unknown signup value and a missing issuer are each a 503 that names the problem", async () => {
    const unknown = await fixture({ ...env, WANDERPAGE_SIGNUP: "everyone" }).handle(listRequest(`Bearer ${await mint(owner)}`)),
      noIssuer = await fixture({ WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks`, WANDERPAGE_SIGNUP: "open" }).handle(
        listRequest(`Bearer ${await mint(owner)}`)
      );
    expect(unknown.status).toBe(503);
    expect(JSON.stringify(await unknown.json())).toContain("WANDERPAGE_SIGNUP");
    expect(noIssuer.status).toBe(503);
    expect(await noIssuer.json()).toMatchObject({ missing: ["WANDERPAGE_OAUTH_ISSUER"] });
  });

  it("R2: the owner's token passes the gate, and the owner subject gets one stable session", async () => {
    const { handle, sessions } = fixture(),
      response = await handle(listRequest(`Bearer ${await mint(owner)}`));
    expect(response.status).toBe(200);
    expect(await sessions.secretFor(owner)).toBe(await sessions.secretFor(owner));
    expect(await sessions.secretFor(owner)).not.toBe(await sessions.secretFor("someone-else"));
  });

  it("R2: a story created in the owner's session is not readable in another subject's session", async () => {
    const { stories, sessions } = fixture(),
      story = await stories.createStory(await sessions.secretFor(owner), {
        title: "Lisbon in spring",
        peopleMode: "exclude",
        locationPrivacy: "broad",
        termsVersion: currentDisclosureVersion,
        uploadConsentVersion: currentDisclosureVersion,
      });
    await expect(stories.getOwnedStory(await sessions.secretFor("someone-else"), story.id)).rejects.toThrow();
    expect(await stories.listOwnedStories(await sessions.secretFor("someone-else"))).toEqual([]);
    expect((await stories.listOwnedStories(await sessions.secretFor(owner))).map(entry => entry.id)).toEqual([story.id]);
  });

  it("R3: the requirement, its architecture component and the design unit are linked in the docs", async () => {
    const requirements = parseDocument(await readDoc("REQUIREMENTS.md"), "REQUIREMENTS.md", ["SN", "REQ"]).items,
      architecture = parseDocument(await readDoc("ARCHITECTURE.md"), "ARCHITECTURE.md", ["ARCH"]).items,
      design = parseDocument(await readDoc("DESIGN.md"), "DESIGN.md", ["DES"]).items,
      requirement = requirements.find(item => item.id === "REQ-WEB-12"),
      component = architecture.find(item => item.id === "ARCH-WEB-MCP"),
      unit = design.find(item => item.id === "DES-WEB-MCP");
    expect(requirement?.up).toContain("SN-10");
    expect(component?.up).toEqual(["REQ-WEB-12"]);
    expect(unit?.up).toEqual(["ARCH-WEB-MCP"]);
  });
});
