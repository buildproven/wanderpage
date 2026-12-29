import { createCipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DownloadLinks,
  downloadLinkKey,
  downloadLinkLifetimeMs,
  MemoryDownloadLinkStore,
  openDownloadLink,
  sealDownloadLink,
} from "@/lib/web/download-link";
import { MemoryLinkStore, openLink, sealedLinkKey, sealLink } from "@/lib/web/sealed-link";
import {
  MemoryUploadLinkStore,
  openUploadLink,
  sealUploadLink,
  uploadLinkKey,
  UploadLinks,
  uploadLinkLifetimeMs,
} from "@/lib/web/upload-link";

// @verifies DES-WEB-MCP, ARCH-WEB-STORY, REQ-WEB-01

const pepper = ["sealed", "link", "test", "pepper", "value", "long", "enough"].join("-"),
  now = new Date("2026-12-29T10:00:00Z"),
  ownerSecret = ["owner", "session", "value"].join("-"),
  purposes = [
    {
      name: "upload",
      key: uploadLinkKey,
      seal: sealUploadLink,
      open: openUploadLink,
      Links: UploadLinks,
      Store: MemoryUploadLinkStore,
      lifetime: uploadLinkLifetimeMs,
      exists: "UPLOAD_LINK_EXISTS",
    },
    {
      name: "download",
      key: downloadLinkKey,
      seal: sealDownloadLink,
      open: openDownloadLink,
      Links: DownloadLinks,
      Store: MemoryDownloadLinkStore,
      lifetime: downloadLinkLifetimeMs,
      exists: "DOWNLOAD_LINK_EXISTS",
    },
  ] as const;

describe("sealed one-time links shared by upload and download", () => {
  for (const purpose of purposes) {
    describe(purpose.name, () => {
      it("derives the key from the pepper under its own label, as before the share", () => {
        const expected = createHmac("sha256", pepper).update(`wanderpage-${purpose.name}-link-key-v1`).digest();
        expect(purpose.key(pepper).equals(expected)).toBe(true);
        expect(sealedLinkKey(purpose.name, pepper).equals(expected)).toBe(true);
      });

      it("refuses an empty pepper with the message of its purpose", () => {
        expect(() => purpose.key("")).toThrow(`WANDERPAGE_SESSION_PEPPER is required for ${purpose.name} links.`);
      });

      it("seals under the context wanderpage-<name>-link-v1 and opens the claims", () => {
        const key = purpose.key(pepper),
          claims = { linkId: randomUUID(), storyId: randomUUID(), expiresAt: new Date(now.getTime() + 60_000), ownerSecret },
          token = purpose.seal(claims, key);
        expect(purpose.open(token, key, now)).toEqual({ ok: true, claims });
        expect(openLink(purpose.name, token, key, now)).toEqual({ ok: true, claims });
        expect(sealLink(purpose.name, claims, key)).not.toBe(token); // a fresh random IV each time

        // A token sealed by hand with the documented context opens, so the wire format did not change.
        const iv = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
        cipher.setAAD(Buffer.from(`wanderpage-${purpose.name}-link-v1`));
        const plain = JSON.stringify({ v: 1, l: claims.linkId, s: claims.storyId, e: claims.expiresAt.getTime(), k: ownerSecret }),
          sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]),
          byHand = Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url");
        expect(purpose.open(byHand, key, now)).toEqual({ ok: true, claims });
      });

      it("reports expired at the expiry and invalid for forged, tampered and malformed tokens", () => {
        const key = purpose.key(pepper),
          claims = { linkId: randomUUID(), storyId: randomUUID(), expiresAt: now, ownerSecret },
          token = purpose.seal(claims, key);
        expect(purpose.open(token, key, now)).toEqual({ ok: false, reason: "expired" });
        expect(purpose.open(token, purpose.key(`${pepper}-other`), now)).toEqual({ ok: false, reason: "invalid" });
        const bytes = Buffer.from(token, "base64url");
        bytes.writeUInt8(bytes.readUInt8(bytes.length - 1) ^ 1, bytes.length - 1);
        expect(purpose.open(bytes.toString("base64url"), key, now)).toEqual({ ok: false, reason: "invalid" });
        expect(purpose.open("", key, now)).toEqual({ ok: false, reason: "invalid" });
        expect(purpose.open("not a token!", key, now)).toEqual({ ok: false, reason: "invalid" });
        expect(purpose.open("AAAA", key, now)).toEqual({ ok: false, reason: "invalid" });
      });

      it("rejects a key that is not 32 bytes with the message of its purpose", () => {
        expect(() => new purpose.Links({ store: new purpose.Store(), key: Buffer.alloc(16) })).toThrow(
          `The ${purpose.name}-link key must be 32 bytes.`
        );
      });

      it("issues a link for 15 minutes, opens it, uses it once and then reports it used", async () => {
        const store = new purpose.Store(),
          storyId = randomUUID(),
          id = randomUUID();
        let clock = now;
        const links = new purpose.Links({ store, key: purpose.key(pepper), now: () => clock, newId: () => id }),
          issued = await links.issue(storyId, ownerSecret);
        expect(purpose.lifetime).toBe(15 * 60 * 1000);
        expect(issued.expiresAt.getTime()).toBe(now.getTime() + purpose.lifetime);
        expect(store.rows()).toEqual([{ id, storyId, expiresAt: issued.expiresAt }]);

        const opened = await links.open(issued.token);
        expect(opened).toEqual({ ok: true, claims: { linkId: id, storyId, expiresAt: issued.expiresAt, ownerSecret } });
        if (!opened.ok) throw new Error("the link did not open");
        expect(await links.use(opened.claims)).toBe(true);
        expect(await links.use(opened.claims)).toBe(false);
        expect(await links.open(issued.token)).toEqual({ ok: false, reason: "used" });
        expect(store.rows()[0]?.usedAt).toEqual(now);

        clock = new Date(now.getTime() + purpose.lifetime);
        const second = new purpose.Links({ store: new purpose.Store(), key: purpose.key(pepper), now: () => clock });
        const later = await second.issue(storyId, ownerSecret);
        clock = new Date(clock.getTime() + purpose.lifetime);
        expect(await second.open(later.token)).toEqual({ ok: false, reason: "expired" });
      });

      it("reports invalid when the sealed token has no row, or the row belongs to another story", async () => {
        const key = purpose.key(pepper),
          links = new purpose.Links({ store: new purpose.Store(), key, now: () => now }),
          claims = { linkId: randomUUID(), storyId: randomUUID(), expiresAt: new Date(now.getTime() + 60_000), ownerSecret };
        expect(await links.open(purpose.seal(claims, key))).toEqual({ ok: false, reason: "invalid" });

        const store = new purpose.Store();
        await store.create({ id: claims.linkId, storyId: randomUUID(), expiresAt: claims.expiresAt });
        expect(await new purpose.Links({ store, key, now: () => now }).open(purpose.seal(claims, key))).toEqual({
          ok: false,
          reason: "invalid",
        });
      });

      it("refuses a repeated link id with its own error and uses a link only for its own story", async () => {
        const store = new purpose.Store(),
          row = { id: randomUUID(), storyId: randomUUID(), expiresAt: new Date(now.getTime() + 60_000) };
        await store.create(row);
        await expect(store.create(row)).rejects.toThrow(purpose.exists);
        expect(await store.find(randomUUID())).toBeUndefined();
        expect(await store.use(row.id, randomUUID(), now)).toBe(false);
        expect(await store.use(row.id, row.storyId, row.expiresAt)).toBe(false);
        expect(await store.use(row.id, row.storyId, now)).toBe(true);
      });
    });
  }

  it("never opens a token of one purpose as the other", () => {
    const claims = { linkId: randomUUID(), storyId: randomUUID(), expiresAt: new Date(now.getTime() + 60_000), ownerSecret };
    // Same key, other seal context: only the context keeps the purposes apart.
    const key = uploadLinkKey(pepper);
    expect(openDownloadLink(sealUploadLink(claims, key), key, now)).toEqual({ ok: false, reason: "invalid" });
    expect(openUploadLink(sealDownloadLink(claims, key), key, now)).toEqual({ ok: false, reason: "invalid" });
    // Own key, other purpose: the keys differ.
    expect(uploadLinkKey(pepper).equals(downloadLinkKey(pepper))).toBe(false);
    expect(openDownloadLink(sealUploadLink(claims, uploadLinkKey(pepper)), downloadLinkKey(pepper), now)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("hands out rows as copies, so a caller cannot change a stored link", async () => {
    const store = new MemoryLinkStore("EXISTS"),
      row = { id: randomUUID(), storyId: randomUUID(), expiresAt: new Date(now.getTime() + 60_000) };
    await store.create(row);
    const found = await store.find(row.id);
    if (!found) throw new Error("the row is missing");
    found.usedAt = now;
    for (const copy of store.rows()) copy.usedAt = now;
    expect((await store.find(row.id))?.usedAt).toBeUndefined();
    await expect(store.create(row)).rejects.toThrow("EXISTS");
  });
});
