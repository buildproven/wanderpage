import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
export default defineConfig({
  test: {
    environment: "node",
    // tests/helpers/workspace.ts makes `.wanderpage-test-*` workspaces in the repo root; a killed run can leave one holding copied test files.
    exclude: ["tests/e2e/**", "node_modules/**", ".wanderpage-test-*/**"],
    coverage: { enabled: false },
    // Fails any test that opens a connection off this machine (P-NO-HOST-TOOLS: tests never reach real services).
    setupFiles: ["tests/helpers/no-network.ts"],
    // Keel sets KEEL_TEST_WORKERS to the gate's core share (keel BUI-2523); unset outside a gate.
    maxWorkers: Number(process.env.KEEL_TEST_WORKERS) || undefined,
  },
  resolve: { alias: { "@": resolve(__dirname, ".") } },
});
