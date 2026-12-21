// Tests stay off the host: no internet, no host CLI with the owner's HOME, and no port shared with another checkout.
// Each guard here fails when its isolation is removed, so the flaky failures of 2026-12-12..16 (keel gates) cannot come back unseen.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import config from "../../vitest.config";
import { isolatedClaudeEnv } from "../helpers/claude-validate";
import { appUrl, e2ePorts, staticUrl } from "../helpers/e2e-ports";
import { blockedConnections, connectTarget, isLocalHost } from "../helpers/no-network";
import { freePort, startServerProcess, stopProcess } from "../helpers/server-process";
import { removeTempWorkspace, repoRoot } from "../helpers/workspace";

async function testFiles(folder = join(repoRoot, "tests")): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...(await testFiles(path)));
    else if (/\.(?:test|spec)\.tsx?$/.test(entry.name) || folder.endsWith("helpers")) files.push(path);
  }
  return files;
}

afterEach(() => {
  blockedConnections.splice(0);
});

// @verifies ARCH-QA, SN-11
describe("tests never reach the network", () => {
  it("runs the network guard before every unit test file", () => {
    expect(config.test?.setupFiles).toContain("tests/helpers/no-network.ts");
  });

  it("refuses a fetch to the internet and records it, so the test fails even when the code catches the error", async () => {
    await expect(fetch("http://example.com/")).rejects.toThrow();
    expect(blockedConnections).toEqual(["example.com:80"]);
  });

  it("still lets a test talk to a server on this machine", async () => {
    const server = createServer((_request, response) => response.writeHead(204, { Connection: "close" }).end());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(204);
      expect(blockedConnections).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });

  it("tells local addresses from remote ones", () => {
    for (const host of [undefined, "", "localhost", "127.0.0.1", "127.8.9.1", "::1", "[::1]", "::ffff:127.0.0.1", "app.localhost"])
      expect(isLocalHost(host), String(host)).toBe(true);
    for (const host of ["example.com", "nodejs.org", "10.0.0.1", "192.168.1.2", "8.8.8.8", "2001:db8::1", "::ffff:8.8.8.8"])
      expect(isLocalHost(host), host).toBe(false);
  });

  it("reads the target of every net.Socket#connect form", () => {
    expect(connectTarget([{ host: "nodejs.org", port: 443 }])).toEqual({ host: "nodejs.org", port: 443 });
    expect(connectTarget([[{ host: "nodejs.org", port: "443" }, () => undefined]])).toEqual({ host: "nodejs.org", port: 443 });
    expect(connectTarget([443, "nodejs.org"])).toEqual({ host: "nodejs.org", port: 443 });
    expect(connectTarget([8080])).toEqual({ host: undefined, port: 8080 });
    expect(connectTarget([{ path: "/tmp/socket" }])).toBeUndefined();
    expect(connectTarget(["/tmp/socket"])).toBeUndefined();
  });
});

// @verifies ARCH-QA, SN-11
describe("tests never run the host Claude CLI with the owner's HOME", () => {
  it("starts claude only through tests/helpers/claude-validate.ts", async () => {
    const offenders: string[] = [];
    for (const file of await testFiles()) {
      if (file.endsWith("claude-validate.ts") || file.endsWith("host-isolation.test.ts")) continue;
      if (/(?:spawnSync|spawn|execFile|execFileSync|execSync|execute)\(\s*["'`]claude["'`]/.test(await readFile(file, "utf8")))
        offenders.push(relative(repoRoot, file));
    }
    expect(offenders).toEqual([]);
  });

  it("gives the CLI a private HOME and none of the owner's environment", () => {
    const env = isolatedClaudeEnv("/private/test-home");
    expect(env.HOME).toBe("/private/test-home");
    expect(env.CLAUDE_CONFIG_DIR).toBe("/private/test-home/.claude");
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
    expect(Object.keys(env).sort()).toEqual(
      ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "HOME", "NODE_ENV", "PATH", "TMPDIR"].sort()
    );
  });
});

// @verifies ARCH-QA, SN-11
describe("each checkout serves its browser tests on its own ports", () => {
  it("gives two checkouts different ports and one checkout the same ports every time", () => {
    const first = e2ePorts("/work/wander-page", ""),
      again = e2ePorts("/work/wander-page", ""),
      other = e2ePorts("/work/wander-page-wt-2", "");
    expect(again).toEqual(first);
    expect(other.app).not.toBe(first.app);
    expect(first.static).toBe(first.app + 1);
    expect(first.app).toBeGreaterThanOrEqual(20000);
    expect(first.static).toBeLessThan(40000);
  });

  it("takes a port set by hand and refuses one that is not a port", () => {
    expect(e2ePorts("/any", "47310")).toEqual({ app: 47310, static: 47311 });
    expect(() => e2ePorts("/any", "80")).toThrow(/WANDERPAGE_E2E_PORT/);
    expect(() => e2ePorts("/any", "x")).toThrow(/WANDERPAGE_E2E_PORT/);
  });

  it("names no fixed port in the Playwright config or the specs", async () => {
    const files = [join(repoRoot, "playwright.config.ts"), ...(await testFiles(join(repoRoot, "tests/e2e")))];
    for (const file of files)
      expect(await readFile(file, "utf8"), relative(repoRoot, file)).not.toMatch(/(?:127\.0\.0\.1|localhost):\d{2,5}|--(?:port|listen) \d/);
    const playwright = (await import("../../playwright.config")).default;
    const servers = [playwright.webServer].flat();
    expect(servers.map(server => server?.url)).toEqual([appUrl, staticUrl]);
    expect(playwright.use?.baseURL).toBe(appUrl);
    // The list reporter names every spec it runs, in CI too, so a targeted run shows which specs ran.
    expect(playwright.reporter).toBe("list");
  });
});

// @verifies ARCH-QA, SN-11
describe("a server a test starts always stops", () => {
  let scripts = "";
  beforeAll(async () => {
    scripts = await mkdtemp(join(tmpdir(), "wanderpage-server-process-"));
  });
  afterAll(async () => {
    if (scripts) await removeTempWorkspace(scripts);
  });
  const script = async (name: string, body: string) => {
    const path = join(scripts, name);
    await writeFile(path, body);
    return path;
  };
  const running = (pid: number | undefined) => {
    try {
      process.kill(pid!, 0);
      return true;
    } catch {
      return false;
    }
  };

  it("answers once the server is up and leaves no process after close", async () => {
    const port = await freePort();
    const path = await script(
      "ok.mjs",
      `import { createServer } from "node:http";\nsetTimeout(() => createServer((q, s) => s.end("ok")).listen(${port}, "127.0.0.1"), 300);\n`
    );
    const server = await startServerProcess(path, [], { port, readyLimitMs: 30_000 });
    expect(await (await fetch(server.url)).text()).toBe("ok");
    await server.close();
    expect(running(server.child.pid)).toBe(false);
  }, 60_000);

  it("kills a server that ignores SIGTERM instead of waiting for it forever", async () => {
    const port = await freePort();
    const path = await script(
      "stubborn.mjs",
      `import { createServer } from "node:http";\nprocess.on("SIGTERM", () => {});\ncreateServer((q, s) => s.end("ok")).listen(${port}, "127.0.0.1");\n`
    );
    const server = await startServerProcess(path, [], { port, readyLimitMs: 30_000 });
    await stopProcess(server.child, 500);
    expect(server.child.signalCode).toBe("SIGKILL");
    expect(running(server.child.pid)).toBe(false);
  }, 60_000);

  it("names the server and shows its output when it exits before answering", async () => {
    const path = await script("crash.mjs", 'console.error("DATABASE_URL is required");\nprocess.exit(3);\n');
    await expect(startServerProcess(path, [], { port: await freePort(), readyLimitMs: 30_000 })).rejects.toThrow(
      /crash\.mjs exited \(3\) before it answered:\nDATABASE_URL is required/
    );
  }, 60_000);

  it("never starts a test server through pnpm, npm or npx, whose wrapper does not pass SIGTERM on", async () => {
    const offenders: string[] = [];
    for (const file of await testFiles())
      if (/\bspawn\(\s*["'`](?:pnpm|npm|npx)["'`]/.test(await readFile(file, "utf8"))) offenders.push(relative(repoRoot, file));
    expect(offenders).toEqual([]);
  });
});
