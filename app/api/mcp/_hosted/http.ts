// @design DES-WEB-MCP
// Hosted MCP entry over Streamable HTTP (BUI-2099). Every request passes the bearer-token check of @buildproven/mcp-oauth first: no or
// an invalid token is a 401 whose WWW-Authenticate header points at /.well-known/oauth-protected-resource, and another subject is a 403.
// With `WANDERPAGE_SIGNUP=open` (BUI-2215) every valid token's subject is served, each with its own owner session. BUI-2456: open-mode
// subjects are `github:<id>`; `WANDERPAGE_LEGACY_SUBJECTS` maps an id to the login its owner session was bound under.
// BUI-2338: each request ends within `MCP_REQUEST_BUDGET_MS` (the token check within `JWKS_BUDGET_MS`), with an error that names what
// did not answer, and logs one line with its JSON-RPC method, status and duration.
import { authorizeMcpRequest, resourceUrls, signupMode, type AuthorizeConfig, type SignupMode } from "@buildproven/mcp-oauth";
import { createMcpHandler, type AuthInfo, type McpHttpHandler } from "@modelcontextprotocol/server";
import { createHostedServer, type HostedServerOptions } from "@/app/api/mcp/_hosted/server";

/** The settings prefix shared by the OAuth server and the token check: `WANDERPAGE_OAUTH_ISSUER` and so on. */
export const hostedPrefix = "WANDERPAGE";

type Env = Readonly<Record<string, string | undefined>>;
export type HostedDependencies = Pick<
  HostedServerOptions,
  "stories" | "sessions" | "removeObjects" | "uploadLinks" | "downloadLinks" | "usage"
>;

export type HostedMcpOptions = {
  /** Settings source, read on each request. Default `process.env`. */
  env?: Env;
  /** Replaces the issuer's remote key set (tests). */
  keys?: AuthorizeConfig["keys"];
  /** The story service and owner sessions, or the 503 that names the missing settings. */
  dependencies: () => HostedDependencies | Response;
  /** The most one request may take, response body included. Default `MCP_REQUEST_BUDGET_MS`. */
  requestBudgetMs?: number;
  /** The most the token check may wait for the issuer's signing keys. Default `JWKS_BUDGET_MS`. */
  jwksBudgetMs?: number;
  /** Receives one entry per request. Default: one JSON line on `console.info`. */
  log?: (entry: McpRequestLog) => void;
};

/**
 * The most one hosted request may take, response body included (BUI-2338): well under the 10 s the hosted service allows and the 300 s
 * function timeout. A request still running then is answered with an error that names its JSON-RPC call.
 */
export const MCP_REQUEST_BUDGET_MS = 9_000;
/** The most the token check may wait for the issuer's signing keys (JWKS), inside the request budget. */
export const JWKS_BUDGET_MS = 4_000;

/** How a request ended: answered (any status), stopped at the JWKS or request budget, or closed by the client first. */
export type McpRequestOutcome = "answered" | "jwks_timeout" | "budget_exceeded" | "client_closed";

/** The one log entry per /api/mcp request. It holds no token, argument or result. */
export type McpRequestLog = {
  route: "/api/mcp";
  httpMethod: string;
  /** The JSON-RPC method, or `batch`; undefined for a request with no JSON-RPC body (GET, DELETE, unreadable JSON). */
  rpcMethod: string | undefined;
  /** The tool name of a `tools/call`. */
  tool: string | undefined;
  status: number;
  durationMs: number;
  outcome: McpRequestOutcome;
};

type RpcCall = { method: string | undefined; tool: string | undefined; id: string | number | undefined };
type Served = { response: Response; outcome: McpRequestOutcome };
const noCall: RpcCall = { method: undefined, tool: undefined, id: undefined };

export function createHostedMcpHandler(options: HostedMcpOptions) {
  const env = () => options.env ?? process.env,
    budgetMs = options.requestBudgetMs ?? MCP_REQUEST_BUDGET_MS,
    jwksMs = options.jwksBudgetMs ?? JWKS_BUDGET_MS,
    log = options.log ?? writeLog;
  return async (request: Request): Promise<Response> => {
    const started = performance.now(),
      deadline = new AbortController(),
      timer = setTimeout(() => deadline.abort(), budgetMs);
    // Read inside the guarded path below, so a body that fails to read (the client went away mid-body) is still logged.
    let call = noCall,
      logged = false;
    const finish = (status: number, outcome: McpRequestOutcome) => {
      if (logged) return;
      logged = true;
      clearTimeout(timer);
      log({
        route: "/api/mcp",
        httpMethod: request.method,
        rpcMethod: call.method,
        tool: call.tool,
        status,
        durationMs: Math.round(performance.now() - started),
        outcome,
      });
    };
    let served: Served | undefined;
    try {
      // A body that arrives too slowly to read in budget is named by no method; `serve` then meets the same deadline.
      call = (await firstOf(rpcCallOf(request), deadline.signal)) ?? noCall;
      // The SDK sees the deadline as the request's abort signal, so it ends the exchange when the budget runs out.
      // Built from its parts: the route's Request can come from another realm (Next.js), which `new Request(request)` turns into the
      // string "[object Request]" and fails on (BUI-2338).
      // The body read is held to the deadline too, so a body that stalls still ends in the budget error.
      const bounded = await firstOf(boundedRequest(request, AbortSignal.any([request.signal, deadline.signal])), deadline.signal);
      served = bounded ? await firstOf(serve(bounded), deadline.signal) : undefined;
    } catch (error) {
      finish(500, request.signal.aborted ? "client_closed" : "answered");
      throw error;
    }
    if (!served) {
      const response = budgetExceeded(call, budgetMs);
      finish(response.status, "budget_exceeded");
      return response;
    }
    const { response, outcome } = served;
    return boundedBody(response, {
      deadline: deadline.signal,
      id: call.id,
      label: callLabel(call),
      budgetMs,
      onEnd: ended => finish(response.status, ended === "answered" ? outcome : ended),
    });
  };

  async function serve(request: Request): Promise<Served> {
    const auth = await firstOf(
      authorizeMcpRequest(request, { prefix: hostedPrefix, env: env(), keys: options.keys }),
      AbortSignal.timeout(jwksMs)
    );
    if (!auth) return { response: jwksTimeout(jwksMs), outcome: "jwks_timeout" };
    if (!auth.ok) return { response: auth.response, outcome: "answered" };
    const dependencies = options.dependencies();
    if (dependencies instanceof Response) return { response: dependencies, outcome: "answered" };
    // One handler per request (the SDK transport is per request and keeps no session), so each request's server uses that request's
    // dependencies, never the first request's.
    const settings = env(),
      signup = signupMode(hostedPrefix, settings),
      ownerSubject = (settings[`${hostedPrefix}_OWNER_SUBJECT`] ?? "").trim();
    const handler: McpHttpHandler = createMcpHandler(({ authInfo }) =>
      createHostedServer({
        ...dependencies,
        subject: servedSubject(subjectOf(authInfo), signup, ownerSubject, legacySubjects(settings[`${hostedPrefix}_LEGACY_SUBJECTS`])),
        ownerSubject,
        signup,
        publicOrigin: new URL(request.url).origin,
      })
    );
    return { response: await handler.fetch(request, { authInfo: auth.value }), outcome: "answered" };
  }
}

/** A copy of `request` that aborts with `signal`, made from its URL, method, headers and body, never from the object itself. */
export async function boundedRequest(request: Request, signal: AbortSignal): Promise<Request> {
  const method = request.method.toUpperCase(),
    body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
  return new Request(request.url, { method, headers: new Headers(request.headers), body, signal });
}

/** `work`'s value, or undefined once `signal` aborts first. A rejection of `work` before then rejects. */
function firstOf<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
    work.then(
      value => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
    if (signal.aborted) stop();
  });
}

/**
 * The response with a body that ends by the deadline (BUI-2338). A body still open then (an SSE stream whose result has not come)
 * gets, for a request with an id, a final JSON-RPC error event naming the call; then it closes and the upstream stream is cancelled.
 * `onEnd` runs once: when the body ends, fails, is stopped at the deadline, or the client cancels it.
 */
export function boundedBody(
  response: Response,
  options: {
    deadline: AbortSignal;
    id: string | number | undefined;
    label: string;
    budgetMs: number;
    onEnd: (outcome: McpRequestOutcome) => void;
  }
): Response {
  const upstream = response.body;
  if (!upstream) {
    options.onEnd("answered");
    return response;
  }
  const reader = upstream.getReader(),
    streamed = (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream"),
    encoder = new TextEncoder();
  // `listening` removes the deadline listener once the body has ended some other way.
  const listening = new AbortController();
  let ended = false;
  const end = (outcome: McpRequestOutcome) => {
    ended = true;
    listening.abort();
    options.onEnd(outcome);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const stopAtDeadline = () => {
        if (ended) return;
        if (streamed && options.id !== undefined) {
          const message = budgetMessage(options.label, options.budgetMs);
          controller.enqueue(
            encoder.encode(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: options.id, error: { code: -32603, message } })}\n\n`
            )
          );
        }
        controller.close();
        end("budget_exceeded");
        // The client already has the error event and a closed body; a failure to cancel the SDK's stream changes nothing it sees.
        reader.cancel(new Error(budgetMessage(options.label, options.budgetMs))).catch(() => undefined);
      };
      options.deadline.addEventListener("abort", stopAtDeadline, { once: true, signal: listening.signal });
      if (options.deadline.aborted) stopAtDeadline();
    },
    async pull(controller) {
      if (ended) return;
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (ended) return;
        end("answered");
        controller.error(error);
        return;
      }
      if (ended) return;
      if (chunk.done) {
        end("answered");
        controller.close();
        return;
      }
      controller.enqueue(chunk.value);
    },
    async cancel(reason) {
      if (ended) return;
      end("client_closed");
      await reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** The JSON-RPC method, tool and id of a POST body, read from a copy so the SDK still reads the original. */
async function rpcCallOf(request: Request): Promise<RpcCall> {
  if (request.method.toUpperCase() !== "POST") return noCall;
  let body: unknown;
  try {
    body = JSON.parse(await request.clone().text());
  } catch (error) {
    // An unreadable or non-JSON body is the SDK's to refuse (400); the log then names no method.
    if (error instanceof SyntaxError || error instanceof TypeError) return noCall;
    throw error;
  }
  if (Array.isArray(body)) return { ...noCall, method: "batch" };
  if (!isRecord(body)) return noCall;
  const method = typeof body.method === "string" ? body.method : undefined,
    params = isRecord(body.params) ? body.params : undefined,
    tool = method === "tools/call" && typeof params?.name === "string" ? params.name : undefined,
    id = typeof body.id === "string" || typeof body.id === "number" ? body.id : undefined;
  return { method, tool, id };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function callLabel(call: RpcCall) {
  return [call.method ?? "the request", call.tool].filter(Boolean).join(" ");
}

const seconds = (ms: number) => `${ms / 1000} s`;

function budgetMessage(label: string, budgetMs: number) {
  return `Wanderpage stopped ${label} after ${seconds(budgetMs)}: it did not finish within the hosted request budget. Try again; if it keeps failing, the service is degraded.`;
}

/** The 504 for a request whose response did not start within the budget: a JSON-RPC error when the request has an id. */
function budgetExceeded(call: RpcCall, budgetMs: number) {
  const message = budgetMessage(callLabel(call), budgetMs);
  return Response.json(
    call.id === undefined
      ? { error: "server_error", error_description: message }
      : { jsonrpc: "2.0", id: call.id, error: { code: -32603, message } },
    { status: 504, headers: { "cache-control": "no-store" } }
  );
}

/** The 504 for a token check whose signing keys did not load within the JWKS budget. */
function jwksTimeout(jwksMs: number) {
  return Response.json(
    {
      error: "server_error",
      error_description: `The token check stopped: the issuer signing keys (JWKS, ${hostedPrefix}_OAUTH_JWKS_URL) did not answer within ${seconds(jwksMs)}. Try again.`,
    },
    { status: 504, headers: { "cache-control": "no-store" } }
  );
}

function writeLog(entry: McpRequestLog) {
  console.info(JSON.stringify({ event: "mcp_request", ...entry }));
}

function subjectOf(authInfo: AuthInfo | undefined) {
  const subject = authInfo?.extra?.subject;
  return typeof subject === "string" ? subject : undefined;
}

/**
 * The subject whose owner session serves the request. mcp-oauth 0.3.0 signs an open-mode token with `github:<id>` and refuses a login
 * subject, but `mcp_owner_bindings` rows and the session secrets derived from them (`HostedOwnerSessions`) are keyed by the subject
 * string, so a `github:<id>` token would start a fresh session and orphan the stories bound under the login (BUI-2456). An open-mode
 * `github:<id>` listed in `WANDERPAGE_LEGACY_SUBJECTS` is served as the login it was bound under. An owner-mode token names
 * `OWNER_GITHUB_LOGIN` as configured, and the owner's login in any case still maps back to `WANDERPAGE_OWNER_SUBJECT`.
 */
function servedSubject(subject: string | undefined, signup: SignupMode, ownerSubject: string, legacy: ReadonlyMap<string, string>) {
  if (signup !== "open" || !subject) return subject;
  const bound = legacy.get(subject);
  if (bound) return bound;
  if (ownerSubject && subject.toLowerCase() === ownerSubject.toLowerCase()) return ownerSubject;
  return subject;
}

const legacyEntry = /^(github:[1-9][0-9]*)\s*=\s*(\S+)$/;

/**
 * Reads `WANDERPAGE_LEGACY_SUBJECTS`: comma-separated `github:<id>=<login>` entries, each naming the subject a GitHub account was
 * bound under before open mode moved to `github:<id>`. An entry with any other key (a login, a malformed id) or an empty value is
 * ignored, so the setting can only ever map an id subject.
 */
function legacySubjects(value: string | undefined) {
  const entries = new Map<string, string>();
  for (const part of (value ?? "").split(",")) {
    const found = legacyEntry.exec(part.trim());
    if (found) entries.set(found[1]!, found[2]!);
  }
  return entries;
}

/** RFC 9728 metadata: the MCP URL of this deployment and the authorization server that signs its owner in. */
export function protectedResourceMetadata(request: Request, env: Env = process.env) {
  const name = `${hostedPrefix}_OAUTH_ISSUER`,
    issuer = (env[name] ?? "").trim();
  if (!isSecureUrl(issuer)) return configurationProblem(issuer ? [] : [name], issuer ? [name] : []);
  return Response.json(
    {
      resource: resourceUrls(request).mcpUrl,
      authorization_servers: [issuer.replace(/\/+$/, "")],
      bearer_methods_supported: ["header"],
      resource_name: "Wanderpage",
    },
    { headers: { "cache-control": "no-store" } }
  );
}

/** A 503 naming each missing or unusable setting, never its value. */
export function configurationProblem(missing: string[], invalid: string[], detail = "not an https URL") {
  const parts = [missing.length ? `missing ${missing.join(", ")}` : "", invalid.length ? `${detail}: ${invalid.join(", ")}` : ""].filter(
    Boolean
  );
  return Response.json(
    { error: "server_error", error_description: `Hosted Wanderpage MCP configuration: ${parts.join("; ")}`, missing, invalid },
    { status: 503, headers: { "cache-control": "no-store" } }
  );
}

function isSecureUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}
