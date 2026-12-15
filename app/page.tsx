// @design DES-SITE-LANDING
// The landing page says who can sign in from `WANDERPAGE_SIGNUP` (BUI-2215), read by @buildproven/mcp-oauth with the prefix the hosted
// MCP entry passes (`hostedPrefix`, app/api/mcp/_hosted/http.ts; not imported, so this page does not bundle the MCP server). The root
// layout is force-dynamic, so each request reads the current setting.
import { signupMode } from "@buildproven/mcp-oauth";
import type { Metadata } from "next";
import Landing from "@/components/Landing";
import { hostedPageMetadata } from "@/lib/site-meta";

export const metadata: Metadata = hostedPageMetadata({
  path: "/",
  title: "Wanderpage — Your trip, edited into a story",
  description: "Turn a folder of vacation photos into a cinematic travel story—kept local until you choose to share it.",
});

export default function Home() {
  return <Landing signup={signupMode("WANDERPAGE")} />;
}
