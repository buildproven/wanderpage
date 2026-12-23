// @design DES-MCP-PUBLISH
// Relative imports only: tsx does not apply tsconfig "@/" paths to files under node_modules.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildContactSheet } from "../ai/contact-sheet";
import { deployAfterPrivacyScan, PrivacyScanError } from "../publishing/privacy";
import type { TripManifest } from "../schemas/trip";
import { runStaticExport } from "../static-export-run";
import { shareableSiteFolder } from "../static-output";
import { syncPublishedAssets } from "../trips/assets";
import { normalizeDraft } from "../trips/draft";
import { setTripPublished, writeTrip } from "../trips/publish";
import { exclusive } from "./draft-tools";
import { assertPrivatePath, LocalCommandError, readDraft, validateDraft } from "./local";

export type DraftChanges = {
  removePhotoIds?: string[];
  heroPhotoId?: string;
  title?: string;
  captions?: Array<{ photoId: string; caption: string }>;
};

/** Tiles per contact sheet (`buildContactSheet` lays out 4 x 4). */
export const photosPerSheet = 16;

/**
 * Most contact sheets one preview returns. A sheet is a 1200 x 1000 JPEG, about 1,600 image tokens (width x height / 750), so 8 sheets
 * stay under claude.ai's 20 images per message and Claude Code's default 25,000-token MCP output limit, which counts image data.
 */
export const maxPreviewSheets = 8;

/**
 * Applies chat edits to a private draft through the same `normalizeDraft` check Studio uses. Every change is checked against the draft
 * before anything is written, so a rejected edit leaves the draft file unchanged.
 */
export function editDraft(root: string, slug: string, changes: DraftChanges) {
  return exclusive(async () => {
    const manifest = await readDraft(root, slug);
    if (manifest.published)
      throw new LocalCommandError(
        "VALIDATION_FAILED",
        `Draft ${slug} is published. Unpublish it (\`wanderpage unpublish ${slug}\` or Studio) before editing it.`
      );
    const { removePhotoIds = [], heroPhotoId, title, captions = [] } = changes;
    if (!removePhotoIds.length && heroPhotoId === undefined && title === undefined && !captions.length)
      throw new LocalCommandError("INVALID_ARGUMENT", "Give at least one change: removePhotoIds, heroPhotoId, title, or captions.");
    const ids = new Set(manifest.photos.map(photo => photo.id)),
      removed = new Set(removePhotoIds);
    const unknown = [...removed, ...(heroPhotoId === undefined ? [] : [heroPhotoId]), ...captions.map(item => item.photoId)].filter(
      id => !ids.has(id)
    );
    if (unknown.length) throw new LocalCommandError("INVALID_ARGUMENT", `Photo not in draft ${slug}: ${[...new Set(unknown)].join(", ")}`);
    if (heroPhotoId !== undefined && removed.has(heroPhotoId))
      throw new LocalCommandError("INVALID_ARGUMENT", `Photo ${heroPhotoId} cannot be both removed and the hero.`);
    const removedCaption = captions.find(item => removed.has(item.photoId));
    if (removedCaption)
      throw new LocalCommandError("INVALID_ARGUMENT", `Photo ${removedCaption.photoId} is removed, so it has no caption.`);
    const caption = new Map(captions.map(item => [item.photoId, item.caption.trim()]));
    const photos = manifest.photos
      .filter(photo => !removed.has(photo.id))
      .map(photo => {
        if (!caption.has(photo.id)) return photo;
        const text = caption.get(photo.id)!;
        return { ...photo, caption: text || undefined };
      });
    const draft = normalizeDraft({
      ...manifest,
      published: false,
      title: title?.trim() ?? manifest.title,
      heroPhotoId: heroPhotoId ?? manifest.heroPhotoId,
      photos,
    });
    return { slug, manifest: await writeTrip(root, slug, draft) };
  });
}

/**
 * Contact sheets (JPEG, base64) of the draft's photos in story order, tiled from the published medium WebP files, never the originals.
 * Every photo is checked, but one `page` (from 1) holds at most `maxPreviewSheets` sheets. When photos follow this page, `omittedPhotos` gives
 * their count (they are the last ones in `photoIds`) and `nextPage` the page that starts with them.
 */
export async function previewDraft(root: string, slug: string, page = 1) {
  const manifest = await readDraft(root, slug),
    perPage = maxPreviewSheets * photosPerSheet,
    pages = Math.max(1, Math.ceil(manifest.photos.length / perPage));
  if (!Number.isInteger(page) || page < 1 || page > pages)
    throw new LocalCommandError(
      "INVALID_ARGUMENT",
      `Draft ${slug} has ${pages} preview page${pages === 1 ? "" : "s"}; there is no page ${page}.`
    );
  const tiles = await Promise.all(
    manifest.photos.map(async photo => {
      const name = basename(photo.srcMedium);
      if (photo.srcMedium !== `/trip/generated/${slug}/${name}` || !/^[a-z0-9-]+-medium\.webp$/i.test(name))
        throw new LocalCommandError("VALIDATION_FAILED", `Photo ${photo.id} has no published WebP image in draft ${slug}.`);
      return { id: photo.id, analysisPath: await assertPrivatePath(root, join(".trip-assets", slug, name)) };
    })
  );
  const directory = await mkdtemp(join(tmpdir(), "wanderpage-preview-"));
  try {
    const sheets: string[] = [],
      shown = tiles.slice((page - 1) * perPage, page * perPage);
    for (let start = 0; start < shown.length; start += photosPerSheet) {
      const sheet = await buildContactSheet(shown.slice(start, start + photosPerSheet), join(directory, `sheet-${sheets.length + 1}.jpg`));
      sheets.push((await readFile(sheet)).toString("base64"));
    }
    const omitted = tiles.length - (page - 1) * perPage - shown.length;
    return {
      slug,
      title: manifest.title,
      heroPhotoId: manifest.heroPhotoId,
      photoIds: tiles.map(tile => tile.id),
      sheets,
      ...(omitted ? { omittedPhotos: omitted, nextPage: page + 1 } : {}),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export type PublishOptions = {
  /** Builds the static site into `<root>/out` and its shareable copy into `<root>/out/site`; defaults to the project's static export. */
  buildSite?: (root: string) => Promise<void>;
  /** Hosting step for `out/site`, run only after the privacy scan passes. None by default: `out/site/` is the shareable site. */
  deploy?: (outputPath: string) => Promise<void>;
  /** Time between progress notifications while a build or the deploy runs; `publishHeartbeatMs` by default. */
  heartbeatMs?: number;
};

/**
 * Well inside the MCP client SDK's default 60 s tool-call timeout, so a client that resets its timeout on progress keeps waiting through a
 * long build.
 */
export const publishHeartbeatMs = 10_000;

/** The per-call MCP context `publishSite` reports progress through: the client's progress token and the request's notifier. */
export type PublishProgress = {
  /** The `_meta.progressToken` of the `tools/call` request; without one the client did not ask for progress, so none is sent. */
  progressToken?: string | number;
  notify: (notification: {
    method: "notifications/progress";
    params: { progressToken: string | number; progress: number; total: number; message: string };
  }) => Promise<void>;
};

/** Stages `publishSite` reports, in order; each notification is sent before its stage starts. */
export const publishStages = [
  "Building the static site export into out/",
  "Running the privacy scan on out/site/",
  "Privacy scan passed; deploying",
] as const;

/**
 * Publishes a draft, rebuilds the static site, and scans the shareable site `out/site` (no Studio or demo page, the folder
 * scripts/deploy.ts deploys) through the privacy-gated deploy path. On any failure the draft goes back
 * to its previous state and the site is rebuilt without it, so a site that fails the scan is never deployed. When the caller gives a
 * progress token, a progress notification announces each stage (export, privacy scan, deploy); one that cannot be sent fails the publish
 * like any other step. While the export, the deploy or the rollback's rebuild runs, a heartbeat repeats every `heartbeatMs`; the
 * progress value always rises, as MCP requires.
 */
export function publishSite(
  root: string,
  slug: string,
  { buildSite = runStaticExport, deploy = async () => undefined, heartbeatMs = publishHeartbeatMs }: PublishOptions = {},
  progress?: PublishProgress
) {
  let current = 0,
    beats = 0;
  const send = async (value: number, text: string) => {
    if (progress?.progressToken === undefined) return;
    await progress.notify({
      method: "notifications/progress",
      params: { progressToken: progress.progressToken, progress: value, total: publishStages.length, message: text },
    });
  };
  const stage = async (index: number) => {
    current = index;
    beats = 0;
    await send(index, publishStages[index]!);
  };
  /** Runs `work` with a heartbeat. A lost heartbeat must not stop the work (a rollback least of all); the next stage reports a dead client. */
  const beating = async (text: string, work: () => Promise<void>) => {
    if (progress?.progressToken === undefined) return work();
    const timer = setInterval(() => {
      beats += 1;
      void send(current + beats / (beats + 1), text).catch(() => undefined);
    }, heartbeatMs);
    try {
      await work();
    } finally {
      clearInterval(timer);
    }
  };
  return exclusive(async () => {
    const original = await readDraft(root, slug),
      outputPath = join(root, "out", shareableSiteFolder);
    // Same revalidation as `wanderpage publish`; it writes nothing, so a refusal here needs no rollback.
    const { manifestDigest, assetTreeDigest } = await validateDraft(root, slug);
    try {
      const manifest = await setTripPublished(root, slug, true);
      await stage(0);
      await beating(publishStages[0], () => buildSite(root));
      await stage(1);
      const scan = await deployAfterPrivacyScan({
        outputPath,
        deploy: async () => {
          await stage(2);
          await beating(publishStages[2], () => deploy(outputPath));
        },
      });
      if (!scan.deployed) throw new PrivacyScanError(scan.findings);
      return {
        slug,
        title: manifest.title,
        published: manifest.published,
        path: `/trips/${slug}`,
        outputPath,
        privacy: { passed: true, scannedFiles: scan.files, findings: scan.findings },
        manifestDigest,
        assetTreeDigest,
      };
    } catch (error) {
      await beating("Publish failed; restoring the draft and rebuilding out/", () => restore(root, slug, original, buildSite, error));
      throw error;
    }
  });
}

async function restore(root: string, slug: string, original: TripManifest, buildSite: (root: string) => Promise<void>, cause: unknown) {
  try {
    await writeTrip(root, slug, original);
    await syncPublishedAssets(root);
    await buildSite(root);
  } catch (rollback) {
    throw new Error(`${message(cause)}\nAdditionally, restoring the draft and rebuilding out/ failed: ${message(rollback)}`, {
      cause: rollback,
    });
  }
}

function message(value: unknown) {
  return value instanceof Error ? value.message : String(value);
}
