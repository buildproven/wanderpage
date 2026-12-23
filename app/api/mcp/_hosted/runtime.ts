// @design DES-WEB-MCP
// Production wiring of the hosted MCP entry (BUI-2099): Neon owner sessions and bindings, the hosted StoryService, and the token check.
// BUI-2377: tool-call counts in Neon `mcp_tool_usage`.
import { createHmac } from "node:crypto";
import { boundedNeon, NeonDownloadLinkStore, NeonStoryRepository, NeonUploadLinkStore } from "@/lib/web/neon-repository";
import { getStoryService } from "@/lib/web/runtime";
import { hashSecret } from "@/lib/web/story-service";
import { downloadLinkKey, DownloadLinks } from "@/lib/web/download-link";
import { uploadLinkKey, UploadLinks } from "@/lib/web/upload-link";
import { configurationProblem, createHostedMcpHandler, type HostedDependencies } from "@/app/api/mcp/_hosted/http";
import { HostedOwnerSessions, PostgresOwnerBindingStore } from "@/app/api/mcp/_hosted/owner-sessions";
import { NeonToolUsageStore, toolUsage, USAGE_QUERY_TIMEOUT_MS } from "@/app/api/mcp/_hosted/usage";

const required = ["DATABASE_URL", "WANDERPAGE_SESSION_PEPPER"] as const;

/**
 * The owner-session key, derived from the session pepper under its own label (HMAC key separation), so the hosted MCP needs no extra
 * secret. Rotating the pepper starts a new, empty owner session, as it already ends every web owner session.
 */
export function mcpSessionKey(pepper: string) {
  return createHmac("sha256", pepper).update("wanderpage-mcp-owner-session-key-v1").digest("base64url");
}

/**
 * The hosted dependencies for one request, or a 503 naming each missing setting. Built per request (cheap: `neon(url)` opens no
 * connection), so a changed setting or store is never hidden behind an earlier build. Every query has a deadline (`boundedNeon`, BUI-2338),
 * so a stalled Neon fails the call by name instead of holding the function open.
 */
export function hostedDependencies(env: Readonly<Record<string, string | undefined>> = process.env): HostedDependencies | Response {
  const [url, pepper] = required.map(name => env[name]?.trim() ?? "") as [string, string],
    missing = required.filter((_, index) => ![url, pepper][index]);
  if (missing.length) return configurationProblem(missing, []);
  const sql = boundedNeon(url),
    stories = getStoryService();
  return {
    stories,
    sessions: new HostedOwnerSessions({
      service: stories,
      repository: new NeonStoryRepository(sql),
      bindings: new PostgresOwnerBindingStore(sql),
      key: mcpSessionKey(pepper),
      hashSecret: secret => hashSecret(secret, pepper),
    }),
    uploadLinks: new UploadLinks({ store: new NeonUploadLinkStore(sql), key: uploadLinkKey(pepper) }),
    downloadLinks: new DownloadLinks({ store: new NeonDownloadLinkStore(sql), key: downloadLinkKey(pepper) }),
    // BUI-2377: its own short deadline, so a slow counter adds at most USAGE_QUERY_TIMEOUT_MS to a tool call.
    usage: toolUsage(new NeonToolUsageStore(boundedNeon(url, USAGE_QUERY_TIMEOUT_MS))),
  };
}

export const hostedMcpHandler = createHostedMcpHandler({ dependencies: () => hostedDependencies() });
