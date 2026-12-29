import type { NeonQueryFunction } from "@neondatabase/serverless";
import { describe, expect, it } from "vitest";
import { currentDisclosureVersion } from "@/lib/consent";
import { NeonStoryRepository } from "@/lib/web/neon-repository";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import type { CreateStoryInput, OwnerSession } from "@/lib/web/types";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";

const owner = "owner-login",
  serverKey = "k".repeat(40),
  oldVersion = "2026-01-01-older-disclosure",
  storyInput: CreateStoryInput = {
    title: "Lisbon",
    peopleMode: "exclude",
    locationPrivacy: "broad",
    termsVersion: currentDisclosureVersion,
    uploadConsentVersion: currentDisclosureVersion,
  };

function fixture() {
  const repository = new MemoryStoryRepository(),
    stories = new StoryService(repository, { start: async () => ({ workflowRunId: "workflow" }) }, undefined, value => `hash:${value}`),
    sessions = new HostedOwnerSessions({
      service: stories,
      repository,
      bindings: new MemoryOwnerBindingStore(),
      key: serverKey,
      hashSecret: value => `hash:${value}`,
    });
  return { repository, stories, sessions };
}

/** Stores a session as an older disclosure would have: same id and secret hash, older consent versions. */
async function ageSession(repository: MemoryStoryRepository, secret: string) {
  const session = (await repository.findSessionBySecretHash(`hash:${secret}`)) as OwnerSession;
  await repository.createSession({ ...session, termsVersion: oldVersion, uploadConsentVersion: oldVersion });
  return session;
}

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-WEB-02
describe("hosted owner session after the consent version changes (BUI-2800)", () => {
  it("BUI-2800 R1: create_story works on the bound session after the consent version changed", async () => {
    const { repository, stories, sessions } = fixture(),
      secret = await sessions.secretFor(owner);
    await ageSession(repository, secret);
    await expect(stories.createStory(secret, storyInput)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const again = await sessions.secretFor(owner);
    await expect(stories.createStory(again, storyInput)).resolves.toMatchObject({ title: "Lisbon" });
  });

  it("BUI-2800 R2: the session keeps its id and secret and only its two consent versions change", async () => {
    const { repository, sessions } = fixture(),
      secret = await sessions.secretFor(owner),
      before = await ageSession(repository, secret);
    expect(await sessions.secretFor(owner)).toBe(secret);
    const after = (await repository.findSessionBySecretHash(`hash:${secret}`)) as OwnerSession;
    expect(after).toMatchObject({
      id: before.id,
      kind: "owner",
      termsVersion: currentDisclosureVersion,
      uploadConsentVersion: currentDisclosureVersion,
    });
    expect(after.secretHash).toBe(before.secretHash);
  });

  it("BUI-2800 R2: stories made before the change stay with the session", async () => {
    const { repository, stories, sessions } = fixture(),
      secret = await sessions.secretFor(owner),
      story = await stories.createStory(secret, storyInput);
    await ageSession(repository, secret);
    const again = await sessions.secretFor(owner);
    await expect(stories.getOwnedStory(again, story.id)).resolves.toMatchObject({ id: story.id });
  });

  it("BUI-2800 R3: a revoked session is not updated and a new owner session is bound", async () => {
    const { repository, stories, sessions } = fixture(),
      secret = await sessions.secretFor(owner),
      session = await ageSession(repository, secret);
    await repository.createSession({ ...session, termsVersion: oldVersion, uploadConsentVersion: oldVersion, revokedAt: new Date() });
    expect(await repository.updateOwnerSessionConsent(session.id, currentDisclosureVersion, currentDisclosureVersion)).toBe(false);
    expect(((await repository.findSessionBySecretHash(`hash:${secret}`)) as OwnerSession).termsVersion).toBe(oldVersion);
    const replacement = await sessions.secretFor(owner);
    expect(replacement).not.toBe(secret);
    await expect(stories.createStory(replacement, storyInput)).resolves.toMatchObject({ title: "Lisbon" });
  });

  it("BUI-2800 R3: the Neon update touches only owner sessions that are not revoked and sets only the two versions", async () => {
    const calls: string[] = [],
      sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
        calls.push(`${parts.join("?").replace(/\s+/g, " ").trim()} | ${values.join(",")}`);
        return [{ id: "session-id" }];
      }) as unknown as NeonQueryFunction<false, false>,
      repository = new NeonStoryRepository(sql);
    expect(await repository.updateOwnerSessionConsent("session-id", "t1", "u1")).toBe(true);
    expect(calls).toEqual([
      "UPDATE owner_sessions SET terms_version = ?, upload_consent_version = ? WHERE id = ? AND kind = 'owner' AND revoked_at IS NULL RETURNING id | t1,u1,session-id",
    ]);
    const none = new NeonStoryRepository((async () => []) as unknown as NeonQueryFunction<false, false>);
    expect(await none.updateOwnerSessionConsent("session-id", "t1", "u1")).toBe(false);
  });

  it("BUI-2800 R3: a public session is not changed by the owner update", async () => {
    const { repository, stories } = fixture(),
      { session } = await stories.createSession({ termsVersion: oldVersion, uploadConsentVersion: oldVersion });
    expect(await repository.updateOwnerSessionConsent(session.id, currentDisclosureVersion, currentDisclosureVersion)).toBe(false);
    expect(await stories.acceptCurrentConsent(session)).toBe(false);
    expect((await repository.findSessionBySecretHash(session.secretHash))?.termsVersion).toBe(oldVersion);
  });

  it("BUI-2800: a session already on the current versions is reused without an update", async () => {
    const { repository, sessions } = fixture(),
      secret = await sessions.secretFor(owner);
    let updates = 0;
    const original = repository.updateOwnerSessionConsent.bind(repository);
    repository.updateOwnerSessionConsent = async (...args) => {
      updates += 1;
      return original(...args);
    };
    expect(await sessions.secretFor(owner)).toBe(secret);
    expect(updates).toBe(0);
  });
});
