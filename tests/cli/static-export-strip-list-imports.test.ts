import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { localEdition } from "../../bin/local-edition.js";
import { repoRoot } from "../helpers/workspace";

// BUI-2809: scripts/static-export.ts owns the list of hosted-only paths it strips. This test reads that list from the script itself, so a
// hosted route added outside app/api cannot drift from a hand-copied pattern list.
const script = readFileSync(join(repoRoot, "scripts/static-export.ts"), "utf8");

function quoted(text: string) {
  return [...text.matchAll(/"([^"]+)"/g)].map(match => match[1]!);
}

const stripped = quoted(/for \(const serverOnly of \[([\s\S]*?)\]\)/.exec(script)?.[1] ?? "");
// Every `cp(join(root, "assets/x"), join(buildRoot, "y"))` swaps the copied source file `y` for the static counterpart `assets/x`.
const swaps = [...script.matchAll(/cp\(join\(root, "(assets\/[^"]+)"\), join\(buildRoot, "([^"]+)"\)/g)].map(match => ({
  asset: match[1]!,
  target: match[2]!,
}));
const copiedRoots = quoted(/for \(const directory of \[([^\]]*)\]\)/.exec(script)?.[1] ?? "").filter(directory =>
  ["app", "components", "lib"].includes(directory)
);

const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as Parameters<typeof localEdition>[0];
const local = localEdition(pkg);
const installed = new Set([...Object.keys(local.dependencies), ...Object.keys(local.devDependencies)]);

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}

const isStripped = (path: string) => [...stripped, "lib/web"].some(entry => path === entry || path.startsWith(`${entry}/`));

const exported = [
  ...copiedRoots
    .flatMap(root => walk(join(repoRoot, root)))
    .map(path => relative(repoRoot, path))
    .filter(path => !isStripped(path) && !swaps.some(swap => swap.target === path)),
  ...swaps.map(swap => swap.asset),
];

function packagesImportedBy(path: string) {
  const source = readFileSync(join(repoRoot, path), "utf8"),
    found = new Set<string>(),
    pattern = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1]!;
    if (specifier.startsWith(".") || specifier.startsWith("@/") || specifier.startsWith("node:")) continue;
    const [first, second] = specifier.split("/");
    const name = specifier.startsWith("@") ? `${first}/${second}` : first!;
    if (!builtinModules.includes(name)) found.add(name);
  }
  return found;
}

// @verifies DES-PUB-EXPORT, ARCH-CLI, REQ-CLI-06, SN-06
describe("the static export strip list drives the local-edition import check (BUI-2809)", () => {
  it("reads the strip list and the asset swaps from scripts/static-export.ts", () => {
    expect(copiedRoots.sort()).toEqual(["app", "components", "lib"]);
    expect(stripped).toEqual(expect.arrayContaining(["app/api", "app/oauth", "app/upload", "app/download", "app/stories", "app/s"]));
    expect(swaps.map(swap => swap.target)).toEqual(
      expect.arrayContaining(["app/trips/[slug]/page.tsx", "components/SiteFooter.tsx", "app/page.tsx"])
    );
  });

  it("strips only paths that exist, so a renamed hosted route cannot leave a dead entry", () => {
    expect(stripped.filter(path => !existsSync(join(repoRoot, path)))).toEqual([]);
    expect(swaps.filter(swap => !existsSync(join(repoRoot, swap.asset)) || !existsSync(join(repoRoot, swap.target)))).toEqual([]);
  });

  it("leaves no hosted-only route in the exported code", () => {
    expect(exported.length).toBeGreaterThan(20);
    expect(exported.filter(path => /^app\/(oauth|upload|download|api|stories|s|privacy|\.well-known)\//.test(path))).toEqual([]);
    expect(exported.filter(path => path.startsWith("lib/web/"))).toEqual([]);
  });

  it("finds every package the exported code imports in the trimmed dependency list", () => {
    const missing = exported.flatMap(path =>
      [...packagesImportedBy(path)].filter(name => !installed.has(name)).map(name => `${path} -> ${name}`)
    );
    expect(missing).toEqual([]);
  });

  it("never lets exported code reach into the hosted service", () => {
    const reaching = exported.filter(path => /@\/lib\/web\/|\/lib\/web\//.test(readFileSync(join(repoRoot, path), "utf8")));
    expect(reaching).toEqual([]);
  });
});
