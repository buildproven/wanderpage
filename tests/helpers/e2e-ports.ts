// P-TEST-PORT (machine-setup docs/PATTERNS.md): each checkout serves its Playwright run on its own ports, from a hash of its folder,
// so two worktrees that test at the same time never share or reuse a server (keel gates of 2026-12-12 ran two wander-page suites at once
// on the fixed ports 4173 and 4174). WANDERPAGE_E2E_PORT sets the first port by hand; the static server takes the next one.
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function e2ePorts(root = checkout, override = process.env.WANDERPAGE_E2E_PORT) {
  if (override) {
    const app = Number(override);
    if (!Number.isInteger(app) || app < 1024 || app > 65534)
      throw new Error(`WANDERPAGE_E2E_PORT must be a port from 1024 to 65534, not ${override}`);
    return { app, static: app + 1 };
  }
  const hash = createHash("sha256").update(root).digest().readUInt32BE(0);
  // Below 32768: Linux hands out the ports from there up to any program, so a CI run found 32906 taken (2026-12-31).
  const app = 20000 + (hash % 6000) * 2;
  return { app, static: app + 1 };
}

export const ports = e2ePorts();
export const appUrl = `http://127.0.0.1:${ports.app}`;
export const staticUrl = `http://127.0.0.1:${ports.static}`;
