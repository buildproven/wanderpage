import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentDisclosureVersion } from "@/lib/consent";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { StoryService } from "@/lib/web/story-service";
import { HostedOwnerSessions, MemoryOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { repoRoot } from "../helpers/workspace";

const storyInput = {
  title: "Kyoto in autumn",
  peopleMode: "exclude" as const,
  locationPrivacy: "approximate" as const,
  termsVersion: currentDisclosureVersion,
  uploadConsentVersion: currentDisclosureVersion,
};

/** A service on the environment policy (no policy override), and the secret of an owner session. */
async function ownerAttempt() {
  const repository = new MemoryStoryRepository(),
    stories = new StoryService(repository, { start: async () => ({ workflowRunId: "workflow-1" }) }, undefined, value => `hash:${value}`),
    sessions = new HostedOwnerSessions({
      service: stories,
      repository,
      bindings: new MemoryOwnerBindingStore(),
      key: "k".repeat(40),
      hashSecret: value => `hash:${value}`,
    });
  return stories.createStory(await sessions.secretFor("owner-login"), storyInput, "client");
}

// BUI-2896: .env.example lists the owner generation switch that lib/web/story-service.ts reads, with the value that keeps the default.
// @verifies DES-WEB-STORY, ARCH-WEB-STORY, REQ-WEB-09
describe("BUI-2896: .env.example lists WANDERPAGE_OWNER_GENERATION_ENABLED", () => {
  afterEach(() => vi.unstubAllEnvs());

  const lines = readFileSync(join(repoRoot, ".env.example"), "utf8").split("\n");
  const entry = lines.filter(line => line.startsWith("WANDERPAGE_OWNER_GENERATION_ENABLED="));

  it("lists the variable once, next to WANDERPAGE_GENERATION_ENABLED", () => {
    expect(entry).toHaveLength(1);
    const index = lines.findIndex(line => line.startsWith("WANDERPAGE_GENERATION_ENABLED="));
    expect(index).toBeGreaterThan(-1);
    expect(lines.indexOf(entry[0]!) - index).toBeLessThanOrEqual(3);
  });

  it("holds a value the server accepts, and that value admits the owner as when the variable is unset", async () => {
    vi.stubEnv("WANDERPAGE_GENERATION_ENABLED", "false");
    vi.stubEnv("WANDERPAGE_OWNER_GENERATION_ENABLED", undefined);
    await expect(ownerAttempt()).resolves.toMatchObject({ status: "uploading" });
    vi.stubEnv("WANDERPAGE_OWNER_GENERATION_ENABLED", entry[0]!.split("=")[1]!);
    await expect(ownerAttempt()).resolves.toMatchObject({ status: "uploading" });
  });
});
