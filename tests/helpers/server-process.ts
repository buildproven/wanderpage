// A server a test starts and must stop. It runs the program with node itself, never through `pnpm exec` or `npx`: pnpm 11 does not pass
// SIGTERM on to the program it starts and does not exit, so a test that waited for its exit hung until the 180 s test timeout and left a
// `next-server` running after every run (tests/integration/photo-folder.test.ts, keel gates e9463ab and 150d7b0, 2026-12-12).
// Every wait has a named limit sized for a loaded machine (P-NAMED-WAITS), and a failure says what the server printed.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { repoRoot } from "./workspace";

/** How long a server may take to answer its first request on a loaded machine. */
export const serverReadyLimitMs = 90_000;
/** How long a server may take to exit after SIGTERM before it is killed. */
export const serverStopLimitMs = 10_000;

export type ServerProcess = { url: string; child: ChildProcess; output: () => string; close: () => Promise<void> };

/** A TCP port that is free on 127.0.0.1 now. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  await new Promise<void>((resolve, reject) => probe.close(error => (error ? reject(error) : resolve())));
  if (!address || typeof address === "string") throw new Error("The port probe did not bind a TCP port");
  return address.port;
}

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

function waitForExit(child: ChildProcess, limitMs: number): Promise<boolean> {
  if (exited(child)) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), limitMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** Stops the server: SIGTERM, then SIGKILL when it has not exited within {@link serverStopLimitMs}. Never waits forever. */
export async function stopProcess(child: ChildProcess, limitMs = serverStopLimitMs): Promise<void> {
  if (exited(child)) return;
  child.kill("SIGTERM");
  if (await waitForExit(child, limitMs)) return;
  child.kill("SIGKILL");
  if (!(await waitForExit(child, limitMs))) throw new Error(`Server process ${child.pid} did not exit after SIGKILL`);
}

/**
 * Starts `node <script> ...args` and resolves once GET `url` answers 2xx; rejects with the server's output when it exits first or
 * does not answer within `readyLimitMs`.
 */
export async function startServerProcess(
  script: string,
  args: string[],
  options: { port: number; env?: NodeJS.ProcessEnv; cwd?: string; readyLimitMs?: number }
): Promise<ServerProcess> {
  const url = `http://127.0.0.1:${options.port}`,
    limit = options.readyLimitMs ?? serverReadyLimitMs;
  const child = spawn(process.execPath, [script, ...args], {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let printed = "";
  child.stdout!.on("data", chunk => (printed += String(chunk)));
  child.stderr!.on("data", chunk => (printed += String(chunk)));
  const server: ServerProcess = { url, child, output: () => printed, close: () => stopProcess(child) };
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    if (exited(child)) throw new Error(`Server ${script} exited (${child.exitCode ?? child.signalCode}) before it answered:\n${printed}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, Math.min(10_000, deadline - Date.now()))) });
      if (response.ok) return server;
    } catch {
      // Not listening yet, or the first answer is still being rendered.
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  await stopProcess(child);
  throw new Error(`Server ${script} did not answer ${url} within ${limit / 1000} s:\n${printed}`);
}

/** `next start <root>` on a free port, run with node so that close() stops it. */
export async function startNextServer(root: string, env: Record<string, string> = {}): Promise<ServerProcess> {
  const port = await freePort();
  return startServerProcess(join(repoRoot, "node_modules/next/dist/bin/next"), ["start", root, "--port", String(port)], {
    port,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...env },
  });
}
