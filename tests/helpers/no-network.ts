// Vitest setup file: a unit test never reaches the internet. Every TCP or TLS connection (fetch, http, net, tls all end in
// net.Socket#connect) to a host other than this machine fails at once and fails the test, even when the code under test catches the
// error and falls back quietly. Inject a fake fetch or a fake dependency instead (see `offline` in tests/mcp/server.test.ts).
// Tests that must reach a real service live in tests/live and set WANDERPAGE_LIVE_TEST=1, which turns this guard off.
import { isIP } from "node:net";
import net from "node:net";
import { afterEach, expect } from "vitest";

const loopbackNames = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "::"]);

/** True for an address on this machine: loopback names, 127.0.0.0/8, ::1 and IPv4-mapped loopback. */
export function isLocalHost(host: string | undefined): boolean {
  if (host === undefined || host === "") return true; // Node connects to localhost when no host is given.
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (loopbackNames.has(bare) || bare.endsWith(".localhost")) return true;
  if (isIP(bare) === 4) return bare.startsWith("127.");
  if (bare.startsWith("::ffff:")) return bare.slice(7).startsWith("127.");
  return false;
}

/** Where a net.Socket#connect call goes, or undefined for a Unix socket or named pipe (always local). */
export function connectTarget(args: unknown[]): { host?: string; port?: number } | undefined {
  const [first, second] = args;
  if (Array.isArray(first)) return connectTarget(first); // net internals pass the normalized [options, callback] pair.
  if (typeof first === "object" && first !== null) {
    const options = first as { host?: string; port?: number | string; path?: string };
    if (options.path !== undefined) return undefined;
    return { host: options.host, port: Number(options.port) };
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return undefined;
  return { host: typeof second === "string" ? second : undefined, port: Number(first) };
}

export const blockedConnections: string[] = [];
const guardOff = process.env.WANDERPAGE_LIVE_TEST === "1";

const original = net.Socket.prototype.connect;
if (!guardOff) {
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = connectTarget(args);
    if (target && !isLocalHost(target.host)) {
      const where = `${target.host}:${target.port}`;
      blockedConnections.push(where);
      const error = new Error(`A test tried to reach the network (${where}); inject a fake instead (tests/helpers/no-network.ts).`);
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return (original as (...rest: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
}

afterEach(() => {
  const reached = blockedConnections.splice(0);
  expect(reached, "the test tried to reach the network; inject a fake fetch or dependency").toEqual([]);
});
