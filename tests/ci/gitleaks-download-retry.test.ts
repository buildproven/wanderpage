import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// BUI-2903: one transient 5xx from GitHub's release host must not fail the
// required security check, so the pinned gitleaks download retries, bounded.
/** The security job's curl call that downloads the pinned gitleaks archive, as one line. */
const text = readFileSync(resolve(__dirname, "../../.github/workflows/quality.yml"), "utf8");
const calls = text
  .replace(/\\\n\s*/g, " ")
  .split("\n")
  .filter(line => /^\s*curl\b.*gitleaks\/releases\/download/.test(line));

// @verifies REQ-REL-03
describe("gitleaks download retry", () => {
  it("has one gitleaks download", () => {
    expect(calls).toHaveLength(1);
  });

  it("retries a transient failure, including an HTTP 5xx", () => {
    expect(calls[0]).toMatch(/--retry\s+[1-9]\d*\b/);
    expect(calls[0]).toMatch(/--retry-delay\s+[1-9]\d*\b/);
    expect(calls[0]).toMatch(/--retry-all-errors\b/);
  });

  it("bounds each attempt so a hung download cannot stall the job", () => {
    expect(calls[0]).toMatch(/--connect-timeout\s+[1-9]\d*\b/);
    expect(calls[0]).toMatch(/--max-time\s+[1-9]\d*\b/);
  });

  it("keeps --fail, https only and the SHA-256 check of the binary", () => {
    expect(calls[0]).toMatch(/--fail\b/);
    expect(calls[0]).toMatch(/--proto '=https'/);
    expect(text).toMatch(/GITLEAKS_SHA256\}.*\| sha256sum --check -/);
  });
});
