// @design DES-WEB-MCP
// One-time download links (BUI-2146). A chat cannot receive a file from a connector, so `download_page` returns a link that opens a
// page in the owner's browser, where one button downloads the story as a ZIP. The mechanism is the one of `upload-link.ts` with its own
// key label, seal context and `download_links` rows, so a token for one purpose never opens for the other. The token is sealed with
// AES-256-GCM and carries the owner session secret; the row holds only the link id, the story id, the expiry and the used time. The
// seal, the key and the stores are the ones of `sealed-link.ts`.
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
export const downloadLinkLifetimeMs = 15 * 60 * 1000;

export type DownloadLinkClaims = LinkClaims;
export type OpenedDownloadLink = OpenedLink;

/**
 * The 32-byte AES key, derived from `WANDERPAGE_SESSION_PEPPER` under the label `download-link` (HMAC key separation, as
 * `uploadLinkKey`), so links need no extra secret. Rotating the pepper voids every open link.
 */
export function downloadLinkKey(pepper: string) {
  return sealedLinkKey("download", pepper);
}

export function sealDownloadLink(claims: DownloadLinkClaims, key: Buffer) {
  return sealLink("download", claims, key);
}

/** Opens a sealed token: `invalid` for anything forged, tampered with or malformed, `expired` at or after its expiry. */
export function openDownloadLink(token: string, key: Buffer, now: Date): OpenedDownloadLink {
  return openLink("download", token, key, now);
}

export type DownloadLinkStore = LinkStore;

export type DownloadLinksOptions = LinksOptions & {
  /** `downloadLinkKey` of the session pepper in production. */
  key: Buffer;
};

export class DownloadLinks extends SealedLinks {
  constructor(options: DownloadLinksOptions) {
    super("download", downloadLinkLifetimeMs, options);
  }
}

/** Process-local links, for tests. */
export class MemoryDownloadLinkStore extends MemoryLinkStore {
  constructor() {
    super("DOWNLOAD_LINK_EXISTS");
  }
}
