import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RootLayout from "@/app/layout";
import TermsPage, { metadata } from "@/app/terms/page";

const root = join(import.meta.dirname, "..", ".."),
  text = renderToStaticMarkup(<TermsPage />)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

// @verifies DES-WEB-TERMS, DES-SITE-META, ARCH-WEB-UI, REQ-UI-09
describe("the hosted terms of use", () => {
  it("names the company, disclaims warranties and limits liability", () => {
    expect(text).toContain("Vibe Build Lab LLC, trading as BuildProven");
    expect(text).toMatch(/without warranties of any kind/);
    expect(text).toMatch(/not liable for any loss or damage/);
    expect(text).toMatch(/State of Wyoming/);
  });

  it("says whose the photos are and who answers for publishing them", () => {
    expect(text).toMatch(/You keep your rights in your photos and words/);
    expect(text).toMatch(/You are responsible for what you upload and publish/);
  });

  it("has its own canonical address", () => {
    expect(metadata.alternates?.canonical).toBe("/terms");
    expect(metadata.description).toBeTruthy();
  });

  it("is linked, with the privacy policy, from every hosted page and left out of a user's exported site", () => {
    const html = renderToStaticMarkup(<RootLayout>{<main>page</main>}</RootLayout>),
      footer = html.slice(html.lastIndexOf("<footer"));
    expect(footer).toContain('href="/terms"');
    expect(footer).toContain('href="/privacy"');
    expect(readFileSync(join(root, "scripts/static-export.ts"), "utf8")).toContain('"app/terms"');
  });
});
