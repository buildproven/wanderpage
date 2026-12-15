// @design DES-SITE-STORY
import type { Metadata } from "next";
import type { TripManifest } from "@/lib/schemas/trip";
import { siteOrigin } from "@/lib/site-meta";

/**
 * Link-preview tags for a published story. The preview image needs an absolute
 * URL, so it is emitted only when the owner says where the site will live
 * (`WANDERPAGE_SITE_URL`); without it the title and description still travel.
 * Only fields already public in the manifest are used, so this cannot widen
 * what a story discloses.
 */
export function storyShareMetadata(trip: TripManifest, siteUrl = process.env.WANDERPAGE_SITE_URL): Metadata {
  const base = parseSiteUrl(siteUrl),
    hero = trip.photos.find(photo => photo.id === trip.heroPhotoId),
    title = `${trip.title} — Wanderpage`,
    images = base && hero ? [{ url: hero.srcLarge, width: hero.width, height: hero.height, alt: hero.alt }] : undefined;
  return {
    title,
    description: trip.subtitle,
    ...(base ? { metadataBase: base } : {}),
    openGraph: { type: "article", title: trip.title, description: trip.subtitle, siteName: "Wanderpage", ...(images ? { images } : {}) },
    twitter: {
      card: images ? "summary_large_image" : "summary",
      title: trip.title,
      description: trip.subtitle,
      ...(images ? { images } : {}),
    },
  };
}

/**
 * Link-preview tags for a story published on the hosted service at `/s/<slug>`. The preview image is the story's cover
 * (hero) photo, which the page itself shows and `/api/media` already serves to anyone with the link; no other photo is
 * named, so a preview never discloses more than the page.
 */
export function hostedStoryMetadata(trip: TripManifest, slug: string): Metadata {
  const meta = storyShareMetadata(trip, siteOrigin),
    path = `/s/${slug}`;
  return { ...meta, alternates: { canonical: path }, openGraph: { ...meta.openGraph, url: path } };
}

function parseSiteUrl(value: string | undefined) {
  const text = value?.trim();
  if (!text) return undefined;
  const url = URL.parse(text);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:"))
    throw new Error(`WANDERPAGE_SITE_URL must be a full address such as https://trips.example.com (got "${text}")`);
  // Story images are root-absolute (/trip/...), so the site must live at the root of its host; a path would break the preview image.
  if (url.pathname !== "/" || url.search || url.hash)
    throw new Error(`WANDERPAGE_SITE_URL must be just the site origin, without a path (got "${text}")`);
  return url;
}
