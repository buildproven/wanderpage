import { defineConfig, devices } from "@playwright/test";
import { appUrl, ports, staticUrl } from "./tests/helpers/e2e-ports";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  // "list" in CI too (Playwright's CI default is "dot"): it names each spec, which Keel's targeted red proof needs to see that the specs
  // it was given ran (keel gate 18bc297, 2026-12-21, fell back to two full base runs because the dot output named no spec).
  reporter: "list",
  use: { baseURL: appUrl, trace: "on-first-retry" },
  // The ports are this checkout's own (tests/helpers/e2e-ports.ts), so a server already on them is this checkout's to reuse.
  webServer: [
    { command: `pnpm preview --port ${ports.app}`, url: appUrl, reuseExistingServer: !process.env.CI, timeout: 120000 },
    {
      command: `pnpm exec serve out --listen ${ports.static} --no-clipboard`,
      url: staticUrl,
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
    },
  ],
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["iPhone 13"], browserName: "chromium" } },
  ],
});
