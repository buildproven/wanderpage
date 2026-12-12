import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Landing from "@/components/Landing";

function visibleText(html: string) {
  return (
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      // A closing inline tag (a link, code) right before a period is not a word gap.
      .replace(/ ([.,])/g, "$1")
      .trim()
  );
}

function claudeSection(html: string) {
  return /<section[^>]*aria-labelledby="claude-title"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
}

// @verifies REQ-UI-08, ARCH-SITE, DES-SITE-LANDING
describe("REQ-UI-08: the landing page shows how to use Wanderpage in Claude", () => {
  const html = renderToStaticMarkup(createElement(Landing)),
    section = claudeSection(html),
    steps = [...section.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(match => visibleText(match[1] ?? ""));

  it("has exactly one 'Use it in Claude' section", () => {
    expect(visibleText(html).match(/Use it in Claude/g)).toHaveLength(1);
    expect(section).toMatch(/<h2 id="claude-title">Use it in Claude<\/h2>/);
  });

  it("gives the five plugin steps in order", () => {
    expect(steps).toHaveLength(5);
    expect(steps[0]).toMatch(/^01 Connect the Wanderpage plugin in claude\.ai\./);
    expect(steps[1]).toMatch(/^02 Say "make a trip page from my photos"/);
    expect(steps[2]).toMatch(/^03 Open the upload link/);
    expect(steps[3]).toMatch(/^04 Publish/);
    expect(steps[4]).toMatch(/^05 Download the ZIP/);
  });

  it("links claude.ai and names the server URL in the connect step", () => {
    expect(section).toContain('href="https://claude.ai"');
    expect(steps[0]).toContain("Its server URL is https://wanderpage.buildproven.ai/api/mcp.");
  });

  it("says sign-in is invite-only by default and names GitHub sign-in when signup is open", () => {
    expect(visibleText(section)).toContain("Sign-in is invite-only for now.");
    const open = visibleText(claudeSection(renderToStaticMarkup(createElement(Landing, { signup: "open" }))));
    expect(open).toContain("Any GitHub account can sign in.");
    expect(open).not.toMatch(/invite-only/i);
  });

  it("has no link to the retired browser creator", () => {
    for (const signup of ["owner", "open"] as const)
      expect(renderToStaticMarkup(createElement(Landing, { signup }))).not.toMatch(/href="\/create/);
  });
});
