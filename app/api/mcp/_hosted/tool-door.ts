// @design DES-WEB-MCP
// One stable door to every hosted tool (BUI-2220, REQ-MCP-9). Claude keeps a connector's tool list from the start of a chat, so a
// tool added in a later release is missing from an open chat. `recordTools` keeps each tool the server registers; `run_tool` with no
// arguments lists them all, and with a tool name checks the arguments against that tool's current schema on the server and returns the
// tool's own result. Its own schema never changes. It never runs itself or `delete_story`.
// BUI-2377: given a `ToolUsage`, `recordTools` also counts every call a tool's handler finishes, by tool name and outcome only.
// BUI-2760: a `run_tool` call counts once, under the tool it ran; only a call that runs no tool counts under `run_tool`.
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolUsage } from "@/app/api/mcp/_hosted/usage";

type Handler = (args: Record<string, unknown>, extra: unknown) => unknown;

type ToolConfig = { title?: string; description?: string; inputSchema?: z.ZodType };

export type ToolEntry = { name: string; description: string; inputSchema: z.ZodType; handler: Handler };

export type ToolRegistry = Map<string, ToolEntry>;

/** Tools run_tool does not run: itself, and deletion, which the owner always calls directly. */
export const doorExcluded: ReadonlySet<string> = new Set(["run_tool", "delete_story"]);

const isErrorResult = (result: unknown) =>
  typeof result === "object" && result !== null && (result as { isError?: unknown }).isError === true;

/**
 * `handler`, counting each call it finishes under the tool's registered name: `error` when it throws or returns an `isError` result,
 * else `ok`. The count is awaited (a serverless function may stop once the call answers) and never fails or changes the call.
 */
function counted(name: string, handler: Handler, usage: ToolUsage | undefined): Handler {
  if (!usage) return handler;
  return async (args, extra) => {
    let result: unknown;
    try {
      result = await handler(args, extra);
    } catch (error) {
      await usage.record(name, "error");
      throw error;
    }
    await usage.record(name, isErrorResult(result) ? "error" : "ok");
    return result;
  };
}

/** The counter each registry's door uses for the calls that run no tool. */
const registryUsage = new WeakMap<ToolRegistry, ToolUsage>();

/**
 * Record every tool the server registers from now on; call before the first registerTool. With `usage`, every tool call the handler
 * finishes is counted under that tool, directly or through run_tool (which counts only the tool it ran; see `registerToolDoor`). A call
 * whose arguments the SDK refuses before the handler runs is not counted.
 */
export function recordTools(server: McpServer, usage?: ToolUsage): ToolRegistry {
  const registry: ToolRegistry = new Map();
  const original = server.registerTool.bind(server) as (name: string, config: ToolConfig, handler: Handler) => unknown;
  const recording = (name: string, config: ToolConfig, handler: Handler): unknown => {
    // run_tool counts itself (registerToolDoor): wrapping it here would add a second count to every call it forwards.
    const run = name === "run_tool" ? handler : counted(name, handler, usage);
    registry.set(name, {
      name,
      description: config.description ?? "",
      inputSchema: config.inputSchema ?? z.strictObject({}),
      handler: run,
    });
    return original(name, config, run);
  };
  Object.assign(server, { registerTool: recording });
  if (usage) registryUsage.set(registry, usage);
  return registry;
}

export type CatalogEntry = { name: string; summary: string; arguments: string[] };

const firstSentence = (text: string) => (text.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? text).slice(0, 240);

/** Every tool with a one-line summary and its arguments (required ones end in `*`), sorted by name. */
export function toolCatalog(registry: ToolRegistry): CatalogEntry[] {
  return [...registry.values()]
    .map(entry => {
      const shape = entry.inputSchema instanceof z.ZodObject ? (entry.inputSchema.shape as Record<string, z.ZodType>) : {};
      return {
        name: entry.name,
        summary: firstSentence(entry.description),
        arguments: Object.entries(shape).map(([key, schema]) => (schema.safeParse(undefined).success ? key : `${key}*`)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const runToolInput = z.strictObject({
  tool: z.string().trim().min(1).max(64).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const refused = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

/**
 * Register `run_tool`. A call that runs a tool counts once, under that tool: its registered handler counts the outcome, and arguments
 * that fail the tool's schema count as that tool's `error`. A call that lists the tools or is refused counts under `run_tool`.
 */
export function registerToolDoor(server: McpServer, registry: ToolRegistry) {
  const usage = registryUsage.get(registry);
  server.registerTool(
    "run_tool",
    {
      title: "Run any Wanderpage tool",
      description:
        "List every Wanderpage tool the server has now (call with no arguments), or run one by name with its arguments. Claude keeps the tool list from the start of a chat, so call this first in a chat, and use it for a tool in its list that is missing from yours instead of asking the owner to start a new chat. The arguments are checked against the tool's current schema; the result is the tool's own. delete_story is not available here.",
      inputSchema: runToolInput,
    },
    async ({ tool, arguments: args }, extra): Promise<CallToolResult> => {
      if (tool === undefined) {
        const tools = toolCatalog(registry).filter(entry => entry.name !== "delete_story");
        await usage?.record("run_tool", "ok");
        return { content: [{ type: "text" as const, text: JSON.stringify({ tools }, null, 2) }], structuredContent: { tools } };
      }
      const entry = registry.get(tool);
      if (entry === undefined || doorExcluded.has(tool)) {
        const names = [...registry.keys()].filter(name => !doorExcluded.has(name)).sort();
        await usage?.record("run_tool", "error");
        return refused(`No tool named "${tool}" can be run here; the tools are: ${names.join(", ")}.`);
      }
      const parsed = entry.inputSchema.safeParse(args ?? {});
      if (!parsed.success) {
        await usage?.record(tool, "error");
        return refused(parsed.error.issues.map(issue => `arguments.${issue.path.map(String).join(".")}: ${issue.message}`).join("; "));
      }
      return (await entry.handler(parsed.data as Record<string, unknown>, extra)) as CallToolResult;
    }
  );
}
