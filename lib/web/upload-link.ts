// @design DES-WEB-MCP
// One-time upload links (BUI-2095). A chat attachment never reaches the hosted connector, so `upload_photos` returns a link that opens
// the story's private page in the owner's browser. The token is sealed with AES-256-GCM and carries the owner session secret; the
// `upload_links` row holds only the link id, the story id, the expiry and the used time. The seal, the key and the stores are the
// ones of `sealed-link.ts`, which `download-link.ts` shares.
import {
  MemoryLinkStore,
  openLink,
  sealedLinkKey,
  SealedLinks,
  sealLink,
  type LinkClaims,
  type LinkStore,
  type LinksOptions,
  type OpenedLink,
} from "@/lib/web/sealed-link";

/** How long an issued link can be used. */
export const uploadLinkLifetimeMs = 15 * 60 * 1000;
/** The lifetime, in seconds, of the owner cookie that a used link sets (not the 30 days of a web session). */
export const uploadLinkCookieMaxAge = 60 * 60;
/** The non-secret marker cookie that tells the proxy not to renew a link-set owner cookie. */
export const ownerTtlCookieName = "wanderpage_owner_ttl";
export const ownerTtlLinkValue = "link";

export type UploadLinkClaims = LinkClaims;
export type OpenedUploadLink = OpenedLink;

/**
 * The 32-byte AES key, derived from `WANDERPAGE_SESSION_PEPPER` under the label `upload-link` (HMAC key separation, as `mcpSessionKey`),
 * so links need no extra secret. Rotating the pepper voids every open link, as it already ends every owner session.
 */
export function uploadLinkKey(pepper: string) {
  return sealedLinkKey("upload", pepper);
}

export function sealUploadLink(claims: UploadLinkClaims, key: Buffer) {
  return sealLink("upload", claims, key);
}

/** Opens a sealed token: `invalid` for anything forged, tampered with or malformed, `expired` at or after its expiry. */
export function openUploadLink(token: string, key: Buffer, now: Date): OpenedUploadLink {
  return openLink("upload", token, key, now);
}

export type UploadLinkStore = LinkStore;

export type UploadLinksOptions = LinksOptions & {
  /** `uploadLinkKey` of the session pepper in production. */
  key: Buffer;
};

export class UploadLinks extends SealedLinks {
  constructor(options: UploadLinksOptions) {
    super("upload", uploadLinkLifetimeMs, options);
  }
}

/** Process-local links, for tests. */
export class MemoryUploadLinkStore extends MemoryLinkStore {
  constructor() {
    super("UPLOAD_LINK_EXISTS");
  }
}
