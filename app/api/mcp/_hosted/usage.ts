// @design DES-WEB-MCP
// Tool-call counts of the hosted MCP server (BUI-2377): one counter per UTC day, tool name and outcome, so the owner can see whether
// people use the tools. A count holds no subject, argument or result. Counting never fails a tool call: the first failure of a process
// is logged and the rest are quiet. `GET /api/usage` (app/api/usage/route.ts) returns the last 30 days to the holder of `USAGE_TOKEN`.
import { timingSafeEqual } from "node:crypto";
import type { NeonSql } from "@/lib/web/neon-repository";

export const ToolOutcomes = ["ok", "error"] as const;
export type ToolOutcome = (typeof ToolOutcomes)[number];

/** One stored counter: the `mcp_tool_usage` row (migration 0011). */
export type ToolUsageRow = { day: string; tool: string; outcome: ToolOutcome; count: number };

export interface ToolUsageStore {
  /** Adds 1 to the counter of this UTC day (`YYYY-MM-DD`), tool and outcome. */
  increment(day: string, tool: string, outcome: ToolOutcome): Promise<void>;
  /** Every counter from `firstDay` (`YYYY-MM-DD`, inclusive) on. */
  since(firstDay: string): Promise<ToolUsageRow[]>;
}

/** What the hosted server calls when a tool call ends. It never rejects. */
export type ToolUsage = { record(tool: string, outcome: ToolOutcome): Promise<void> };

/** The days `GET /api/usage` returns: today (UTC) and the 29 days before it. */
export const USAGE_DAYS = 30;

/**
 * The longest one counter query may take. A tool call waits for its count so a serverless function does not stop before the write;
 * this bounds what a slow database adds to the call, well inside the request budget (`MCP_REQUEST_BUDGET_MS`, 9 s).
 */
export const USAGE_QUERY_TIMEOUT_MS = 1_000;

/** The UTC date of `at` as `YYYY-MM-DD`. */
export function usageDay(at: Date) {
  return at.toISOString().slice(0, 10);
}

/** A reporter that logs only the first failure it is given. */
export function failureReporter(log: (line: string) => void = line => console.error(line)) {
  let reported = false;
  return (error: unknown) => {
    if (reported) return;
    reported = true;
    log(
      JSON.stringify({
        event: "mcp_tool_usage_failed",
        error: error instanceof Error ? error.message : String(error),
        note: "Tool calls still succeed; later counting failures in this process are not logged.",
      })
    );
  };
}

/** One reporter per process, so a database that is down logs once, not on every tool call. */
const processFailureReport = failureReporter();

/** Counts each finished tool call in `store`; a failed count goes to `reportFailure` (default: once per process) and is dropped. */
export function toolUsage(store: ToolUsageStore, options: { now?: () => Date; reportFailure?: (error: unknown) => void } = {}): ToolUsage {
  const now = options.now ?? (() => new Date()),
    reportFailure = options.reportFailure ?? processFailureReport;
  return {
    async record(tool, outcome) {
      try {
        await store.increment(usageDay(now()), tool, outcome);
      } catch (error) {
        reportFailure(error);
      }
    },
  };
}

/** Counters in the `mcp_tool_usage` table (migration 0011): one upsert per tool call, so concurrent instances never lose a count. */
export class NeonToolUsageStore implements ToolUsageStore {
  constructor(private readonly sql: NeonSql) {}

  async increment(day: string, tool: string, outcome: ToolOutcome) {
    await this.sql`
      INSERT INTO mcp_tool_usage (day, tool, outcome, count) VALUES (${day}::date, ${tool}, ${outcome}, 1)
      ON CONFLICT (day, tool, outcome) DO UPDATE SET count = mcp_tool_usage.count + 1
    `;
  }

  async since(firstDay: string) {
    const rows = await this.sql`
      SELECT to_char(day, 'YYYY-MM-DD') AS day, tool, outcome, count FROM mcp_tool_usage
      WHERE day >= ${firstDay}::date ORDER BY day, tool, outcome
    `;
    return rows.map(row => ({
      day: String(row.day),
      tool: String(row.tool),
      outcome: outcomeOf(row.outcome),
      count: Number(row.count),
    }));
  }
}

/** Counters in memory, for tests and local runs. */
export class MemoryToolUsageStore implements ToolUsageStore {
  readonly rows: ToolUsageRow[] = [];

  async increment(day: string, tool: string, outcome: ToolOutcome) {
    const row = this.rows.find(entry => entry.day === day && entry.tool === tool && entry.outcome === outcome);
    if (row) row.count += 1;
    else this.rows.push({ day, tool, outcome, count: 1 });
  }

  async since(firstDay: string) {
    return this.rows.filter(row => row.day >= firstDay).map(row => ({ ...row }));
  }
}

function outcomeOf(value: unknown): ToolOutcome {
  const outcome = ToolOutcomes.find(candidate => candidate === value);
  if (!outcome) throw new Error(`mcp_tool_usage holds an unknown outcome: ${String(value)}`);
  return outcome;
}

/** Per day, per tool: how many calls ended ok and how many ended in an error. */
export type UsageReport = {
  from: string;
  to: string;
  days: Record<string, Record<string, Record<ToolOutcome, number>>>;
};

/** The counts of today (UTC) and the `USAGE_DAYS - 1` days before it. */
export async function usageReport(store: Pick<ToolUsageStore, "since">, now: Date): Promise<UsageReport> {
  const to = usageDay(now),
    from = usageDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (USAGE_DAYS - 1)))),
    days: UsageReport["days"] = {};
  for (const row of await store.since(from)) {
    if (row.day > to) continue;
    const tools = (days[row.day] ??= {}),
      counts = (tools[row.tool] ??= { ok: 0, error: 0 });
    counts[row.outcome] += row.count;
  }
  return { from, to, days };
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * `GET /api/usage`: the last 30 days of counts for the bearer of `USAGE_TOKEN`. No or another token, or no `USAGE_TOKEN` set, is a 401;
 * a missing store setting is the 503 `store` returns, and a failed query is a 503 `store_unavailable` (BUI-2760).
 */
export function createUsageHandler(options: {
  env?: () => Env;
  store: (env: Env) => Pick<ToolUsageStore, "since"> | Response;
  now?: () => Date;
}) {
  const env = options.env ?? (() => process.env),
    now = options.now ?? (() => new Date());
  return async (request: Request): Promise<Response> => {
    const settings = env(),
      expected = (settings.USAGE_TOKEN ?? "").trim(),
      authorization = request.headers.get("authorization") ?? "";
    if (!expected || !safeEqual(authorization, `Bearer ${expected}`))
      return Response.json(
        { error: "unauthorized", error_description: "Send the owner's USAGE_TOKEN as a Bearer token." },
        { status: 401, headers: { "cache-control": "no-store", "www-authenticate": "Bearer" } }
      );
    const store = options.store(settings);
    if (store instanceof Response) return store;
    try {
      return Response.json(await usageReport(store, now()), { headers: { "cache-control": "no-store" } });
    } catch (error) {
      // The message can name the database host, so it goes to the log and never into the answer.
      console.error(`GET /api/usage: the counts query failed: ${error instanceof Error ? error.message : String(error)}`);
      return Response.json({ error: "store_unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
    }
  };
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
