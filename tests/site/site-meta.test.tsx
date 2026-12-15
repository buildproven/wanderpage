import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { metadata as demoMetadata } from "@/app/demo/page";
import RootLayout, { metadata as layoutMetadata, viewport } from "@/app/layout";
import { metadata as landingMetadata } from "@/app/page";
import { metadata as privacyMetadata } from "@/app/privacy/page";
import StaticSiteFooter from "@/assets/static-site-footer";
import rawManifest from "@/data/trip.demo.json";
import { TripManifestSchema } from "@/lib/schemas/trip";
import { hostedStoryMetadata } from "@/lib/share-metadata";

const root = join(import.meta.dirname, "..", ".."),
  publicDir = join(root, "public"),
  origin = "https://wanderpage.buildproven.ai";

function publicFile(url: string) {
  return join(publicDir, url.replace(/^\//, ""));
}

/** Width and height from a JPEG's first SOF marker, and whether it still has an EXIF (APP1) segment. */
function jpegInfo(bytes: Buffer) {
  let offset = 2,
    exif = false;
  while (offset + 9 < bytes.length) {
    const marker = bytes[offset + 1]!;
    if (marker === 0xe1) exif = true;
    if (marker >= 0xc0 && marker <= 0xc3) return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5), exif };
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  throw new Error("no SOF marker");
}

function pngSize(bytes: Buffer) {
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

function icoSizes(bytes: Buffer) {
  return Array.from({ length: bytes.readUInt16LE(4) }, (_, index) => bytes[6 + index * 16] || 256).sort((a, b) => a - b);
}

type Image = { url: string | URL; width?: number; height?: number; alt?: string };
function firstImage(images: unknown): Image {
  return (Array.isArray(images) ? images[0] : images) as Image;
}

// @verifies DES-SITE-META, ARCH-SITE, REQ-UI-09, SN-08
describe("hosted link previews, site icons and copyright", () => {
  it.each([
    ["/", landingMetadata],
    ["/privacy", privacyMetadata],
    ["/demo", demoMetadata],
  ] as [string, Metadata][])("%s has a canonical URL, Open Graph and X tags with the 1200 × 630 JPEG card", (path, meta) => {
    expect(String(meta.metadataBase)).toBe(`${origin}/`);
    expect(meta.alternates?.canonical).toBe(path);
    const og = meta.openGraph as Record<string, unknown>,
      twitter = meta.twitter as Record<string, unknown>;
    expect(og).toMatchObject({ url: path, siteName: "Wanderpage", title: meta.title, description: meta.description });
    expect(twitter).toMatchObject({ card: "summary_large_image", title: meta.title, description: meta.description });
    const image = firstImage(og.images);
    expect(firstImage(twitter.images)).toEqual(image);
    expect(image).toMatchObject({ url: "/og-image.jpg", width: 1200, height: 630 });
    expect(image.alt).toBeTruthy();
    const info = jpegInfo(readFileSync(publicFile(String(image.url))));
    expect(info).toEqual({ width: 1200, height: 630, exif: false });
  });

  it("links a favicon (ICO 16/32/48 and SVG), a 180 px home-screen icon and a manifest whose icons exist, and sets theme-color", () => {
    const icons = layoutMetadata.icons as { icon: { url: string; type?: string }[]; apple: { url: string }[] };
    expect(icons.icon.map(icon => icon.url)).toEqual(["/favicon.ico", "/favicon.svg"]);
    expect(icoSizes(readFileSync(publicFile("/favicon.ico")))).toEqual([16, 32, 48]);
    expect(readFileSync(publicFile("/favicon.svg"), "utf8")).toMatch(/^<svg[^>]+viewBox="0 0 64 64"/);
    expect(pngSize(readFileSync(publicFile(icons.apple[0]!.url)))).toBe("180x180");
    expect(layoutMetadata.manifest).toBe("/site.webmanifest");
    const manifest = JSON.parse(readFileSync(publicFile("/site.webmanifest"), "utf8")) as {
      icons: { src: string; sizes: string }[];
      theme_color: string;
    };
    for (const icon of manifest.icons) expect(pngSize(readFileSync(publicFile(icon.src))), icon.src).toBe(icon.sizes);
    expect(manifest.icons.map(icon => icon.sizes)).toContain("512x512");
    expect(viewport.themeColor).toBe(manifest.theme_color);
    // Next serves app/icon.svg as a second, conflicting icon; the set above replaces it.
    expect(existsSync(join(root, "app/icon.svg"))).toBe(false);
  });

  it("ends every hosted page with the BuildProven copyright line, and the shareable site export drops it", () => {
    const html = renderToStaticMarkup(<RootLayout>{<main>page</main>}</RootLayout>),
      footer = html.slice(html.lastIndexOf("<footer"), html.lastIndexOf("</footer>"));
    expect(footer).toContain("© 2026 BuildProven. All rights reserved.");
    expect(html.indexOf("<main>")).toBeLessThan(html.lastIndexOf("<footer"));
    expect(StaticSiteFooter()).toBeNull();
    const exporter = readFileSync(join(root, "scripts/static-export.ts"), "utf8");
    expect(exporter).toMatch(/cp\(join\(root, "assets\/static-site-footer\.tsx"\), join\(buildRoot, "components\/SiteFooter\.tsx"\)\)/);
  });

  it("a hosted published story previews with its cover photo only, at its public /s/ address", () => {
    const trip = TripManifestSchema.parse(rawManifest),
      hero = trip.photos.find(photo => photo.id === trip.heroPhotoId)!,
      meta = hostedStoryMetadata(trip, "pacific-line"),
      og = meta.openGraph as Record<string, unknown>,
      twitter = meta.twitter as Record<string, unknown>;
    expect(String(meta.metadataBase)).toBe(`${origin}/`);
    expect(meta.alternates?.canonical).toBe("/s/pacific-line");
    expect(og).toMatchObject({ url: "/s/pacific-line", siteName: "Wanderpage", title: trip.title, description: trip.subtitle });
    expect(twitter.card).toBe("summary_large_image");
    for (const images of [og.images, twitter.images]) {
      expect(images).toHaveLength(1);
      expect(firstImage(images)).toEqual({ url: hero.srcLarge, width: hero.width, height: hero.height, alt: hero.alt });
    }
  });
  it("ships the icons, manifest and preview card in the npm package, so the local edition and its exports link real files", () => {
    const packed = JSON.parse(
        execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        })
      ) as { files: { path: string }[] }[],
      paths = new Set(packed[0]!.files.map(file => file.path)),
      manifest = JSON.parse(readFileSync(publicFile("/site.webmanifest"), "utf8")) as { icons: { src: string }[] },
      icons = layoutMetadata.icons as { icon: { url: string }[]; apple: { url: string }[] },
      linked = [...icons.icon, ...icons.apple].map(icon => icon.url),
      files = [...linked, String(layoutMetadata.manifest), ...manifest.icons.map(icon => icon.src), "/og-image.jpg"];
    for (const url of files) expect(paths.has(`public${url}`), url).toBe(true);
  }, 60_000);
});
