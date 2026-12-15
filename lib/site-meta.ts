// @design DES-SITE-META
import type { Metadata, Viewport } from "next";

/** The hosted service's own address; link previews need absolute URLs and a canonical address. */
export const siteOrigin = "https://wanderpage.buildproven.ai";
export const siteName = "Wanderpage";
export const themeColor = "#142720";
export const copyrightLine = "© 2026 BuildProven. All rights reserved.";

/** The product card for link previews: 1200 × 630 JPEG (the size Open Graph and X large cards use), metadata stripped. */
export const siteShareImage = {
  url: "/og-image.jpg",
  width: 1200,
  height: 630,
  type: "image/jpeg",
  alt: "Wanderpage: your trip, edited into a story. A misty Pacific coastline behind the product name.",
};

/** Browser-tab and home-screen icons; the files live in `public/` so the shareable site export carries them too. */
export const siteIcons: Metadata = {
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  manifest: "/site.webmanifest",
};

export const siteViewport: Viewport = { themeColor };

/**
 * Link-preview and canonical tags for a hosted product page. Every network reads Open Graph; X reads its own `twitter:*`
 * tags, so both are set from the same title, description and image.
 */
export function hostedPageMetadata({ path, title, description }: { path: string; title: string; description: string }): Metadata {
  return {
    title,
    description,
    metadataBase: new URL(siteOrigin),
    alternates: { canonical: path },
    openGraph: { type: "website", url: path, siteName, title, description, images: [siteShareImage] },
    twitter: { card: "summary_large_image", title, description, images: [siteShareImage] },
  };
}
