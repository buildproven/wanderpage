// @design DES-WEB-MCP
// BUI-2377: the hosted MCP tool-call counts of the last 30 days, for the owner's USAGE_TOKEN only. The logic is in mcp/_hosted/usage.ts.
import { configurationProblem } from "@/app/api/mcp/_hosted/http";
import { createUsageHandler, NeonToolUsageStore } from "@/app/api/mcp/_hosted/usage";
import { boundedNeon } from "@/lib/web/neon-repository";

const usageHandler = createUsageHandler({
  store: env => {
    const url = env.DATABASE_URL?.trim() ?? "";
    return url ? new NeonToolUsageStore(boundedNeon(url)) : configurationProblem(["DATABASE_URL"], []);
  },
});

export function GET(request: Request) {
  return usageHandler(request);
}
