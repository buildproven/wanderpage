// Readers for pnpm-lock.yaml and pnpm-workspace.yaml that check dependency floors without a YAML or semver dependency.

/** A version's major, minor and patch numbers (pre-release and build suffixes dropped). */
export const parseVersion = (version: string) => version.split(/[-+]/)[0]!.split(".").map(Number);

/** Negative when `a` is below `b`, zero when equal, positive when above (major, minor, patch only). */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i += 1) if (left[i] !== right[i]) return (left[i] ?? 0) - (right[i] ?? 0);
  return 0;
}

/** Every resolved version of each package named in the lockfile's `packages:` and `snapshots:` keys. */
export function lockedVersions(lockfile: string): Map<string, Set<string>> {
  const versions = new Map<string, Set<string>>();
  for (const match of lockfile.matchAll(/^ {2}'?((?:@[^@/\s']+\/)?[^@\s']+)@(\d+\.\d+\.\d+[^\s(':]*)/gm)) {
    const [, name, version] = match;
    versions.set(name!, (versions.get(name!) ?? new Set()).add(version!));
  }
  return versions;
}

/** The `overrides:` map of pnpm-workspace.yaml (selector -> range). */
export function workspaceOverrides(workspace: string): Map<string, string> {
  const block = /^overrides:\n((?: {2}.*\n?)*)/m.exec(workspace)?.[1] ?? "";
  const entries = new Map<string, string>();
  for (const line of block.split("\n")) {
    const entry = /^ {2}("?)(.+?)\1:\s*"?(.*?)"?\s*$/.exec(line);
    if (entry) entries.set(entry[2]!, entry[3]!);
  }
  return entries;
}

/** Whether an override range admits a version: every `>=`, `>`, `<`, `<=` or exact comparator must hold. Other forms throw. */
export function rangeAdmits(range: string, version: string): boolean {
  return range
    .trim()
    .split(/\s+/)
    .every(comparator => {
      const parsed = /^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2}(?:-[\w.]+)?)$/.exec(comparator);
      if (!parsed) throw new Error(`unsupported override comparator "${comparator}" in "${range}"`);
      const [, op = "", bound = ""] = parsed;
      const order = compareVersions(version, bound);
      if (op === ">=") return order >= 0;
      if (op === ">") return order > 0;
      if (op === "<=") return order <= 0;
      if (op === "<") return order < 0;
      return order === 0;
    });
}

/** Override entries that target a package, either by bare name or by a `name@range` selector. */
export const overridesFor = (overrides: Map<string, string>, name: string) =>
  [...overrides].filter(([selector]) => selector === name || selector.startsWith(`${name}@`));
