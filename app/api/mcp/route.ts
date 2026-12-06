// @design DES-WEB-MCP
// Hosted MCP entry for Claude on the web, desktop and mobile. Only the owner's access token reaches a tool; the logic is in ./_hosted.
import { hostedMcpHandler } from "@/app/api/mcp/_hosted/runtime";

// BUI-2338: the platform's backstop, well under its 300 s default. The handler itself ends every request within MCP_REQUEST_BUDGET_MS (9 s).
export const maxDuration = 15;

export function GET(request: Request) {
  return hostedMcpHandler(request);
}

export function POST(request: Request) {
  return hostedMcpHandler(request);
}

export function DELETE(request: Request) {
  return hostedMcpHandler(request);
}
