import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import Landing from "@/components/Landing";

// @verifies DES-SITE-LANDING
it("the landing footer links the BuildProven email sign-up, tagged as from Wanderpage", () => {
  const footer = renderToStaticMarkup(createElement(Landing)).split("<footer")[1];
  expect(footer).toContain('href="https://buildproven.ai/subscribe?utm_source=wanderpage&amp;utm_medium=site"');
  expect(footer).toContain("Get updates by email");
});
