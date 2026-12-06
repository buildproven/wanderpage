// BUI-2338 R3 (review follow-up): a request whose body fails to read, as when the client goes away mid-body, still writes its log line.
import { describe, expect, it } from "vitest";
import { createHostedMcpHandler, type McpRequestLog } from "@/app/api/mcp/_hosted/http";

const origin = "https://wander.test",
  env = {
    WANDERPAGE_OAUTH_ISSUER: origin,
    WANDERPAGE_OAUTH_JWKS_URL: `${origin}/oauth/jwks`,
    WANDERPAGE_OWNER_SUBJECT: "owner-login",
  };

/** A POST whose body sends part of a JSON-RPC message, then fails the way an aborted upload does. */
function brokenBodyRequest() {
  const encoder = new TextEncoder(),
    body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"jsonrpc":"2.0","id":1,"method":"tools/'));
        controller.error(new DOMException("The client closed the connection.", "AbortError"));
      },
    });
  return new Request(`${origin}/api/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

// @verifies DES-WEB-MCP, REQ-WEB-09
describe("BUI-2338 R3: a request whose body cannot be read is still logged", () => {
  it("BUI-2338 R3: an AbortError mid-body is logged with status 500 and the error still propagates", async () => {
    const entries: McpRequestLog[] = [],
      handle = createHostedMcpHandler({
        env,
        dependencies: () => {
          throw new Error("dependencies must not be built for an unreadable request");
        },
        log: entry => entries.push(entry),
      });
    await expect(handle(brokenBodyRequest())).rejects.toThrow("The client closed the connection.");
    expect(entries).toEqual([
      expect.objectContaining({ route: "/api/mcp", httpMethod: "POST", rpcMethod: undefined, tool: undefined, status: 500 }),
    ]);
    expect(entries[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });
});
