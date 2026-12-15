// @design DES-SITE-LANDING
import type { Metadata, Viewport } from "next";
import SiteFooter from "@/components/SiteFooter";
import { siteIcons, siteViewport } from "@/lib/site-meta";
import "./globals.css";
import "./lightbox.css";
import "./print.css";

// Hosted pages must render per request so Next can apply the proxy-generated
// CSP nonce to its scripts. The rollback exporter removes this declaration in
// its isolated copy because that artifact has no server or authenticated data.
export const dynamic = "force-dynamic";

// Icons and the manifest apply to every page, the shareable site export included. Link previews and the canonical address are set
// per hosted page (lib/site-meta.ts), so an exported site never points at the hosted service.
export const metadata: Metadata = {
  ...siteIcons,
  title: "Wanderpage — Your trip, edited into a story",
  description: "Turn a folder of vacation photos into a cinematic travel story—kept local until you choose to share it.",
};

export const viewport: Viewport = siteViewport;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const fonts = {
    "--font-editorial": "Georgia, 'Times New Roman', serif",
    "--font-sans": "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    "--font-mono": "'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
  } as React.CSSProperties;
  return (
    <html lang="en">
      <body style={fonts}>
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
