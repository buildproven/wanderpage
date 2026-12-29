import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { realPostgres, storyStores, type StoreFixture } from "@/tests/helpers/story-stores";
import { NeonDownloadLinkStore, NeonStoryRepository, NeonUploadLinkStore, type NeonSql } from "@/lib/web/neon-repository";
import { curationRevision } from "@/lib/web/story-service";
import type { OwnerSession, Story, StoryRepository, StoryRun, StoryUpload } from "@/lib/web/types";

const minute = 60_000,
  day = 24 * 60 * minute,
  now = new Date("2026-12-01T12:00:00.000Z"),
  later = (ms: number) => new Date(now.getTime() + ms),
  manifest = { title: "Oregon Coast", photos: [] } as unknown as NonNullable<Story["manifest"]>,
  limits = { sessionStarts: 3, clientStarts: 6, globalStarts: 25, since: later(-day), now, minPhotos: 1 },
  room = { maxPhotos: 3, maxBytes: 1000 };

// One set of rules, two stores. The in-memory store backs most tests, so it is only worth trusting while Postgres agrees with it.
for (const [name, open] of Object.entries(storyStores))
  // @verifies DES-WEB-STORE, ARCH-WEB-STORE
  describe(`story store contract: ${name}`, () => {
    let fixture: StoreFixture, store: StoryRepository;
    beforeAll(async () => void (fixture = await open()));
    beforeEach(async () => {
      await fixture.clear();
      store = fixture.repository;
    });
    afterAll(() => fixture.close());

    const owner = async (changes: Partial<OwnerSession> = {}) => {
      const value = session(changes);
      await store.createSession(value);
      return value;
    };
    const uploading = async (changes: Partial<Story> = {}, by?: OwnerSession) => {
      const value = story((by ?? (await owner())).id, changes);
      await store.createStory(value);
      return value;
    };
    const ready = async (photos = 1, changes: Partial<Story> = {}, by?: OwnerSession) => {
      const value = await uploading(changes, by);
      for (let n = 0; n < photos; n += 1)
        await store.createUpload(upload(value.id, { status: "confirmed", confirmedAt: now, createdAt: later(n) }));
      return value;
    };
    const processing = async () => {
      const value = await ready(2),
        job = run(value.id);
      await store.queueRun(value, job, limits);
      return store.claimRun(value.id, job.id, now);
    };

    // @verifies REQ-WEB-01
    it("renews a live session and never an expired one", async () => {
      const live = await owner(),
        old = await owner({ expiresAt: later(-1) });
      expect(await store.findSessionBySecretHash(live.secretHash)).toMatchObject({
        id: live.id,
        kind: "public",
        csrfToken: live.csrfToken,
      });
      expect(await store.findSessionBySecretHash("unknown")).toBeUndefined();
      expect((await store.renewSession(live.secretHash, now, later(9 * day)))!.expiresAt).toEqual(later(9 * day));
      expect(await store.renewSession(old.secretHash, now, later(day))).toBeUndefined();
    });

    // @verifies REQ-WEB-02
    it("moves only an owner's session to new consent wording", async () => {
      const mine = await owner({ kind: "owner" }),
        visitor = await owner();
      expect(await store.updateOwnerSessionConsent(mine.id, "t2", "c2")).toBe(true);
      expect(await store.updateOwnerSessionConsent(visitor.id, "t2", "c2")).toBe(false);
      expect(await store.findSessionBySecretHash(mine.secretHash)).toMatchObject({ termsVersion: "t2", uploadConsentVersion: "c2" });
      expect(await store.findSessionBySecretHash(visitor.secretHash)).toMatchObject({ termsVersion: "t1" });
    });

    // @verifies REQ-WEB-10
    it("limits new stories per session and per visitor", async () => {
      const caps = { sessionStories: 1, clientStories: 2, since: later(-day) },
        first = session();
      await store.createSessionAndStoryAdmitted(first, story(first.id), caps);
      await expect(store.createStoryAdmitted(story(first.id), caps)).rejects.toThrow("SESSION_STORY_LIMIT");
      const second = await owner();
      await store.createStoryAdmitted(story(second.id), caps);
      const third = await owner();
      await expect(store.createStoryAdmitted(story(third.id), caps)).rejects.toThrow("CLIENT_STORY_LIMIT");
      const fourth = session();
      await expect(store.createSessionAndStoryAdmitted(fourth, story(fourth.id), caps)).rejects.toThrow("CLIENT_STORY_LIMIT");
      expect(await store.findSessionBySecretHash(fourth.secretHash)).toBeUndefined();
      expect(await store.listStories(first.id)).toHaveLength(1);
    });

    // @verifies REQ-WEB-06
    it("saves only over the version it read, and finds a story by its public address only while published", async () => {
      const value = await uploading(),
        published = await store.saveStory({ ...value, status: "published", publicSlug: "coast-1", publishedAt: now, manifest }, 0);
      expect(published).toMatchObject({ version: 1, manifest: { title: "Oregon Coast" }, publishedAt: now });
      await expect(store.saveStory(value, 0)).rejects.toThrow("STORY_VERSION_CONFLICT");
      expect((await store.findPublishedStoryBySlug("coast-1"))!.id).toBe(value.id);
      await store.saveStory({ ...published, status: "draft" }, 1);
      expect(await store.findPublishedStoryBySlug("coast-1")).toBeUndefined();
      expect(await store.findStory(randomUUID())).toBeUndefined();
    });

    // @verifies REQ-WEB-03
    it("reserves room by photos, bytes, state and one active upload per session", async () => {
      const by = await owner(),
        value = await uploading({}, by),
        first = upload(value.id, { byteSize: 400 });
      await store.reserveUpload(first, room);
      await expect(store.reserveUpload(upload(value.id, { byteSize: 700 }), room)).rejects.toThrow("UPLOAD_BYTES_LIMIT");
      await store.reserveUpload(upload(value.id, { byteSize: 1 }), room);
      await store.reserveUpload(upload(value.id, { byteSize: 1 }), room);
      await expect(store.reserveUpload(upload(value.id, { byteSize: 1 }), room)).rejects.toThrow("UPLOAD_COUNT_LIMIT");
      const other = await uploading({}, by);
      await expect(store.reserveUpload(upload(other.id), room)).rejects.toThrow("SESSION_UPLOAD_LIMIT");

      await store.confirmUpload({ ...first, status: "confirmed", detectedType: "image/jpeg", confirmedAt: now });
      expect(await store.findUpload(first.id)).toMatchObject({ status: "confirmed", byteSize: 400, confirmedAt: now });
      await expect(store.confirmUpload({ ...first, status: "confirmed", confirmedAt: now })).rejects.toThrow("UPLOAD_STATE_CONFLICT");
      await store.saveStory({ ...value, status: "failed" }, 0);
      await expect(store.reserveUpload(upload(value.id), room)).rejects.toThrow("UPLOAD_STATE_CONFLICT");
      expect(await store.findUpload(randomUUID())).toBeUndefined();
    });

    // @verifies REQ-WEB-04
    it("runs one generation from queued to draft, with exactly the photos it started with", async () => {
      const value = await ready(2),
        job = run(value.id),
        queued = await store.queueRun(value, job, limits);
      expect(queued).toMatchObject({ status: "queued", activeRunId: job.id, version: 1 });
      expect((await store.findRun(job.id))!.sourceUploadIds).toEqual((await store.listUploads(value.id)).map(photo => photo.id));
      await expect(store.queueRun(value, run(value.id), limits)).rejects.toThrow("STORY_VERSION_CONFLICT");
      await store.setWorkflowRunId(job.id, "workflow-1", now);
      await store.setWorkflowRunId(job.id, "workflow-1", now);
      await expect(store.setWorkflowRunId(job.id, "workflow-2", now)).rejects.toThrow("RUN_STATE_CONFLICT");
      await expect(store.markRunProgress(value.id, job.id, "curating", 10, now)).rejects.toThrow("RUN_STATE_CONFLICT");

      const claimed = await store.claimRun(value.id, job.id, now);
      expect(claimed.story).toMatchObject({ status: "processing", version: 2 });
      expect(claimed.run).toMatchObject({ status: "processing", attempts: 1, workflowRunId: "workflow-1" });
      const again = await store.claimRun(value.id, job.id, now); // a retried step takes the same run, not a second attempt
      expect(again).toMatchObject({ story: { version: 2 }, run: { attempts: 1 } });
      await store.markRunProgress(value.id, job.id, "writing", 60, later(minute));
      expect(await store.findRun(job.id)).toMatchObject({ stage: "writing", progress: 60, updatedAt: later(minute) });

      await store.completeRun(claimed.story, claimed.run, manifest, now);
      expect(await store.findStory(value.id)).toMatchObject({ status: "draft", manifest: { title: "Oregon Coast" }, version: 3 });
      expect((await store.findStory(value.id))!.activeRunId).toBeUndefined();
      expect(await store.findRun(job.id)).toMatchObject({ status: "complete", progress: 100, finishedAt: now });
      expect((await store.listUploads(value.id)).map(photo => photo.status)).toEqual(["rejected", "rejected"]);
      await expect(store.completeRun(claimed.story, claimed.run, manifest, now)).rejects.toThrow("RUN_STATE_CONFLICT");
      await expect(store.claimRun(value.id, job.id, now)).rejects.toThrow("RUN_STATE_CONFLICT");
      expect(await store.listUploadsByIds([])).toEqual([]);
      expect(await store.listUploadsByIds(claimed.run.sourceUploadIds)).toHaveLength(2);
    });

    it("does not finish a page whose photos changed under it", async () => {
      const claimed = await processing(),
        [photo] = await store.listUploads(claimed.story.id);
      await store.saveUpload({ ...photo!, status: "deleted", deletedAt: now });
      await expect(store.completeRun(claimed.story, claimed.run, manifest, now)).rejects.toThrow("RUN_STATE_CONFLICT");
      expect((await store.findStory(claimed.story.id))!.status).toBe("processing");
    });

    // @verifies REQ-WEB-10
    it("names which generation limit was reached, and never counts a page Claude curated", async () => {
      const by = await owner(),
        value = await ready(1, {}, by);
      await expect(store.queueRun(value, run(value.id), { ...limits, minPhotos: 2 })).rejects.toThrow("SOURCE_NOT_READY");
      await expect(store.queueRun(value, run(value.id), { ...limits, now: later(2 * day) })).rejects.toThrow("SOURCE_NOT_READY");
      await store.createRun(run(value.id, { status: "complete", processorRevision: curationRevision }));
      await store.createRun(run(value.id, { status: "complete" }));
      await expect(store.queueRun(value, run(value.id), { ...limits, globalStarts: 1 })).rejects.toThrow("GLOBAL_GENERATION_LIMIT");
      await expect(store.queueRun(value, run(value.id), { ...limits, clientStarts: 1 })).rejects.toThrow("CLIENT_GENERATION_LIMIT");
      await expect(store.queueRun(value, run(value.id), { ...limits, sessionStarts: 1 })).rejects.toThrow("SESSION_GENERATION_LIMIT");
      await store.queueRun(value, run(value.id), { ...limits, sessionStarts: 2, clientStarts: 2, globalStarts: 2 });
    });

    // @verifies REQ-WEB-07, REQ-WEB-08
    it("deletes in two steps: hidden at once, scrubbed after the grace period, gone after the tombstone", async () => {
      const claimed = await processing(),
        id = claimed.story.id;
      await expect(store.beginDeleteStory(id, randomUUID(), now)).rejects.toThrow("STORY_NOT_FOUND");
      const deleting = await store.beginDeleteStory(id, claimed.story.ownerSessionId, now);
      expect(deleting).toMatchObject({ status: "deleting", deleteAfter: later(15 * minute) });
      expect(await store.findRun(claimed.run.id)).toMatchObject({ status: "cancelled" });
      expect(await store.listStoriesReadyForDeletion(now, 10)).toEqual([]);
      await expect(store.finishDeleteStory(id, now)).rejects.toThrow("STORY_NOT_DELETING");

      const due = later(16 * minute);
      expect((await store.listStoriesReadyForDeletion(due, 10)).map(value => value.id)).toEqual([id]);
      expect((await store.listRunsForDerivativeCleanup(10)).map(value => value.id)).toEqual([claimed.run.id]);
      await store.markRunDerivativesDeleted(claimed.run.id, due);
      expect(await store.listRunsForDerivativeCleanup(10)).toEqual([]);
      await store.finishDeleteStory(id, due);
      const tombstone = (await store.findStory(id))!;
      expect(tombstone).toMatchObject({ status: "deleted", title: "Deleted story" });
      expect(tombstone.admissionKey).toBeUndefined();
      const [photo] = await store.listUploads(id);
      expect(photo).toMatchObject({ originalName: "deleted", status: "deleted" });
      expect((await store.listRuns(id))[0]).toMatchObject({ stage: "deleted", sourceUploadIds: [] });
      await expect(store.beginOperatorDeleteStory(id, due)).rejects.toThrow("STORY_NOT_FOUND");

      expect(await store.purgeDeletedStories(now, 10)).toBe(0);
      expect(await store.purgeDeletedStories(later(day), 10)).toBe(1);
      expect(await store.findStory(id)).toBeUndefined();
      expect(await store.findRun(claimed.run.id)).toBeUndefined();
    });

    // @verifies REQ-WEB-08
    it("lets the operator take down anyone's story", async () => {
      const value = await uploading();
      expect(await store.beginOperatorDeleteStory(value.id, now)).toMatchObject({ id: value.id, status: "deleting" });
      await expect(store.beginOperatorDeleteStory(randomUUID(), now)).rejects.toThrow("STORY_NOT_FOUND");
    });

    // @verifies REQ-WEB-07
    it("expires what was abandoned: stuck runs, old originals, idle private stories and visitor keys", async () => {
      const stuck = await processing(),
        fresh = await processing();
      await store.markRunProgress(fresh.story.id, fresh.run.id, "writing", 50, later(day));
      const expired = await store.expireStaleRuns(later(day), later(day / 2), 10);
      expect(expired.map(value => value.id)).toEqual([stuck.run.id]);
      expect(expired[0]).toMatchObject({ status: "failed", errorCode: "PROCESSING_EXPIRED" });
      expect((await store.findStory(stuck.story.id))!.status).toBe("failed");

      const old = await store.claimExpiredSourceUploads(later(3 * day), 10);
      expect(old.map(value => value.storyId)).toEqual([stuck.story.id, stuck.story.id]); // never the one still being made
      expect(await store.claimExpiredSourceUploads(later(3 * day), 10)).toEqual([]);
      expect(await store.claimExpiredSourceUploads(later(3 * day + 16 * minute), 10)).toHaveLength(2); // a clean-up that died is retried

      expect(await store.clearExpiredAdmissionKeys(later(-day))).toBe(0);
      expect(await store.clearExpiredAdmissionKeys(later(day))).toBe(4);
      expect(await store.claimExpiredPrivateStories(later(day), now, 10)).toEqual([]);
      const idle = await store.claimExpiredPrivateStories(later(40 * day), now, 10);
      expect(idle.map(value => value.status)).toEqual(["deleting", "deleting"]);
    });
  });

// @verifies DES-WEB-STORE, ARCH-WEB-STORE
describe("Postgres only", () => {
  let postgres: Awaited<ReturnType<typeof realPostgres>>;
  beforeAll(async () => void (postgres = await realPostgres()));
  afterAll(() => postgres.database.close());

  // @verifies REQ-WEB-03
  it("lets an upload or download link be used once, for its own story, before it expires", async () => {
    const store = new NeonStoryRepository(postgres.sql),
      by = session(),
      value = story(by.id);
    await store.createSession(by);
    await store.createStory(value);
    for (const links of [new NeonUploadLinkStore(postgres.sql), new NeonDownloadLinkStore(postgres.sql)]) {
      const id = randomUUID(),
        stale = randomUUID();
      await links.create({ id, storyId: value.id, expiresAt: new Date(Date.now() + minute) });
      await links.create({ id: stale, storyId: value.id, expiresAt: new Date(Date.now() - minute) });
      expect(await links.find(id)).toMatchObject({ id, storyId: value.id });
      expect(await links.find(randomUUID())).toBeUndefined();
      expect(await links.use(id, randomUUID(), now)).toBe(false);
      expect(await links.use(stale, value.id, now)).toBe(false);
      expect(await links.use(id, value.id, now)).toBe(true);
      expect(await links.use(id, value.id, now)).toBe(false);
      expect((await links.find(id))!.usedAt).toBeInstanceOf(Date);
    }
  });

  // @verifies REQ-WEB-08
  it("slows repeated operator takedowns and resets after the window", async () => {
    const store = new NeonStoryRepository(postgres.sql);
    expect(await store.consumeOperatorTakedownLimit("key", now, 1, 60)).toEqual({ allowed: true, resetAt: later(minute) });
    expect((await store.consumeOperatorTakedownLimit("key", now, 1, 60)).allowed).toBe(false);
    expect((await store.consumeOperatorTakedownLimit("key", later(2 * minute), 1, 60)).allowed).toBe(true);
  });

  it("refuses a row it cannot trust instead of guessing", async () => {
    const reading = (row: Record<string, unknown>) => new NeonStoryRepository((async () => [row]) as NeonSql),
      photo = {
        id: "u",
        story_id: "s",
        blob_path: "p",
        original_name: "n",
        declared_type: "image/jpeg",
        status: "reserved",
        created_at: now,
      };
    await expect(reading({ ...photo, declared_type: "text/html" }).findUpload("u")).rejects.toThrow("declared_type is invalid");
    await expect(reading({ ...photo, byte_size: "many" }).findUpload("u")).rejects.toThrow("byte_size is invalid");
    await expect(reading({ ...photo, created_at: "never" }).findUpload("u")).rejects.toThrow("created_at is invalid");
    await expect(reading({ ...photo, id: 7 }).findUpload("u")).rejects.toThrow("id is invalid");
    await expect(reading({ id: "x", kind: "admin" }).findSessionBySecretHash("h")).rejects.toThrow();
  });
});

function session(changes: Partial<OwnerSession> = {}): OwnerSession {
  return {
    id: randomUUID(),
    kind: "public",
    secretHash: randomUUID(),
    csrfToken: randomUUID(),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: later(30 * day),
    termsVersion: "t1",
    uploadConsentVersion: "c1",
    ...changes,
  };
}

function story(ownerSessionId: string, changes: Partial<Story> = {}): Story {
  return {
    id: randomUUID(),
    ownerSessionId,
    admissionKey: "visitor",
    status: "uploading",
    title: "Oregon Coast",
    peopleMode: "exclude",
    locationPrivacy: "broad",
    processorRevision: "web-v1",
    sourceExpiresAt: later(day),
    createdAt: now,
    updatedAt: now,
    version: 0,
    ...changes,
  };
}

function run(storyId: string, changes: Partial<StoryRun> = {}): StoryRun {
  return {
    id: randomUUID(),
    storyId,
    processorRevision: "web-v1",
    admissionKey: "visitor",
    admittedAt: now,
    status: "queued",
    stage: "queued",
    progress: 0,
    attempts: 0,
    sourceUploadIds: [],
    updatedAt: now,
    ...changes,
  };
}

function upload(storyId: string, changes: Partial<StoryUpload> = {}): StoryUpload {
  const id = randomUUID();
  return {
    id,
    storyId,
    blobPath: `sources/${storyId}/${id}`,
    originalName: "photo.jpg",
    declaredType: "image/jpeg",
    byteSize: 10,
    status: "reserved",
    createdAt: now,
    ...changes,
  };
}
