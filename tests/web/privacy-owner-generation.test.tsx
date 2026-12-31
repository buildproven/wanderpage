import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import PrivacyPage from "@/app/privacy/page";

const pageText = () =>
  renderToStaticMarkup(<PrivacyPage />)
    .replace(/<[^>]+>/g, " ")
    .replace(/&rsquo;|&#x27;/g, "'")
    .replace(/\s+/g, " ");

afterEach(() => vi.unstubAllEnvs());

// @verifies DES-WEB-STORY, REQ-WEB-09
describe("the privacy page names both generation switches (BUI-2895, BUI-2896)", () => {
  it("BUI-2895: says a signed-in account can still send contact sheets to OpenAI while public generation is off", async () => {
    const text = pageText();
    expect(text).toContain("WANDERPAGE_OWNER_GENERATION_ENABLED=false");
    expect(text).toMatch(/signed-in account can generate one from its private story page even when that is off/);
    expect(text).not.toMatch(/When AI generation is off, nothing goes to OpenAI/);
    expect(await readFile("lib/web/story-service.ts", "utf8")).toContain("process.env.WANDERPAGE_OWNER_GENERATION_ENABLED");
  });

  it("BUI-2895: with open sign-up, says the hash is of the account number and has no end date", () => {
    vi.stubEnv("WANDERPAGE_SIGNUP", "open");
    const text = pageText();
    expect(text).toMatch(/keyed hash of your GitHub login.s account number/);
    expect(text).toContain("kept with no end date");
  });

  it("BUI-2896: .env.example lists the signed-in accounts' switch", async () => {
    expect(await readFile(".env.example", "utf8")).toMatch(/^WANDERPAGE_OWNER_GENERATION_ENABLED=true$/m);
  });
});
