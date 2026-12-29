// @design DES-WEB-MCP
// The sealed one-time link mechanism that `upload-link.ts` (BUI-2095) and `download-link.ts` (BUI-2146) share (BUI-2899). A link is an
// AES-256-GCM token that carries the owner session secret plus one row (link id, story id, expiry, used time) that holds no secret. Each
// purpose gives its own name, which sets its key label and seal context, so a token for one purpose never opens for the other.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";

const version = 1,
  ivBytes = 12,
  tagBytes = 16,
  tokenPattern = /^[A-Za-z0-9_-]{1,4096}$/;

const sealedSchema = z.strictObject({
  v: z.literal(version),
  l: z.uuid(),
  s: z.uuid(),
  e: z.number().int().positive(),
  k: z.string().min(1).max(512),
});

/** One link row, as the `upload_links` and `download_links` tables hold it. */
export type LinkRow = {
  id: string;
  storyId: string;
  expiresAt: Date;
  usedAt?: Date;
};

export type LinkClaims = { linkId: string; storyId: string; expiresAt: Date; ownerSecret: string };
export type OpenedLink = { ok: true; claims: LinkClaims } | { ok: false; reason: "invalid" | "expired" | "used" };

export type LinkStore = {
  create(link: Omit<LinkRow, "usedAt">): Promise<void>;
  find(id: string): Promise<LinkRow | undefined>;
  /** Marks the link used only while it is unused and unexpired, in one conditional write; true when this call used it. */
  use(id: string, storyId: string, now: Date): Promise<boolean>;
};

export type LinksOptions = {
  store: LinkStore;
  /** The purpose's key function applied to the session pepper in production. */
  key: Buffer;
  now?: () => Date;
  newId?: () => string;
};

/**
 * The 32-byte AES key of one purpose, derived from `WANDERPAGE_SESSION_PEPPER` under the label `<name>-link` (HMAC key separation, as
 * `mcpSessionKey`), so links need no extra secret. Rotating the pepper voids every open link.
 */
export function sealedLinkKey(name: string, pepper: string) {
  if (!pepper) throw new Error(`WANDERPAGE_SESSION_PEPPER is required for ${name} links.`);
  return createHmac("sha256", pepper).update(`wanderpage-${name}-link-key-v1`).digest();
}

export function sealLink(name: string, claims: LinkClaims, key: Buffer) {
  const iv = randomBytes(ivBytes),
    cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: tagBytes });
  cipher.setAAD(additionalData(name));
  const plain = JSON.stringify({ v: version, l: claims.linkId, s: claims.storyId, e: claims.expiresAt.getTime(), k: claims.ownerSecret }),
    sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url");
}

/** Opens a sealed token: `invalid` for anything forged, tampered with or malformed, `expired` at or after its expiry. */
export function openLink(name: string, token: string, key: Buffer, now: Date): OpenedLink {
  if (!tokenPattern.test(token)) return { ok: false, reason: "invalid" };
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length <= ivBytes + tagBytes || bytes.toString("base64url") !== token) return { ok: false, reason: "invalid" };
  let plain: string;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, ivBytes), { authTagLength: tagBytes });
    decipher.setAAD(additionalData(name));
    decipher.setAuthTag(bytes.subarray(bytes.length - tagBytes));
    plain = Buffer.concat([decipher.update(bytes.subarray(ivBytes, bytes.length - tagBytes)), decipher.final()]).toString("utf8");
  } catch {
    // GCM authentication failed: the token was not sealed under this key and context, or was changed.
    return { ok: false, reason: "invalid" };
  }
  const parsed = sealedSchema.safeParse(parseJson(plain));
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const claims = { linkId: parsed.data.l, storyId: parsed.data.s, expiresAt: new Date(parsed.data.e), ownerSecret: parsed.data.k };
  if (claims.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}

function additionalData(name: string) {
  return Buffer.from(`wanderpage-${name}-link-v1`);
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** Issues, opens and uses the links of one purpose; `UploadLinks` and `DownloadLinks` give it a name and a lifetime. */
export class SealedLinks {
  constructor(
    private readonly name: string,
    private readonly lifetimeMs: number,
    private readonly options: LinksOptions
  ) {
    if (options.key.length !== 32) throw new Error(`The ${name}-link key must be 32 bytes.`);
  }

  /** Records one link row for the story and returns its sealed token and expiry. */
  async issue(storyId: string, ownerSecret: string) {
    const id = (this.options.newId ?? randomUUID)(),
      expiresAt = new Date(this.now().getTime() + this.lifetimeMs);
    await this.options.store.create({ id, storyId, expiresAt });
    return { token: sealLink(this.name, { linkId: id, storyId, expiresAt, ownerSecret }, this.options.key), expiresAt };
  }

  /** Opens a token without using it: the seal, its expiry and the row, which must exist for that story, be unused and unexpired. */
  async open(token: string): Promise<OpenedLink> {
    const now = this.now(),
      opened = openLink(this.name, token, this.options.key, now);
    if (!opened.ok) return opened;
    const link = await this.options.store.find(opened.claims.linkId);
    if (!link || link.storyId !== opened.claims.storyId) return { ok: false, reason: "invalid" };
    if (link.usedAt) return { ok: false, reason: "used" };
    if (link.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
    return opened;
  }

  /** Uses an opened link once; false when it was already used or has expired since it was opened. */
  use(claims: LinkClaims) {
    return this.options.store.use(claims.linkId, claims.storyId, this.now());
  }

  private now() {
    return this.options.now?.() ?? new Date();
  }
}

/** Process-local links, for tests. `existsError` is the message of the error a repeated link id throws. */
export class MemoryLinkStore implements LinkStore {
  private readonly links = new Map<string, LinkRow>();

  constructor(private readonly existsError: string) {}

  async create(link: Omit<LinkRow, "usedAt">) {
    if (this.links.has(link.id)) throw new Error(this.existsError);
    this.links.set(link.id, { ...link });
  }

  async find(id: string) {
    const link = this.links.get(id);
    return link ? { ...link } : undefined;
  }

  async use(id: string, storyId: string, now: Date) {
    const link = this.links.get(id);
    if (!link || link.storyId !== storyId || link.usedAt || link.expiresAt.getTime() <= now.getTime()) return false;
    link.usedAt = now;
    return true;
  }

  /** Every stored row, as the database would hold it. */
  rows() {
    return [...this.links.values()].map(link => ({ ...link }));
  }
}
