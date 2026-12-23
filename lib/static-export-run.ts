// @design DES-PUB-EXPORT
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/**
 * Builds the static export into `out/`, and the shareable site into `out/site/` while a story is published, with the project's own tsx, so no
 * package manager has to be installed or on PATH. This is the long step of `publish_site`; see "Publish time" in docs/DESIGN.md for its
 * measured time against a client's tool-call timeout.
 */
export async function runStaticExport(root: string) {
  const tsx = createRequire(join(root, "package.json")).resolve("tsx/cli");
  await execute(process.execPath, [tsx, join(root, "scripts/static-export.ts")], { cwd: root, maxBuffer: 10_000_000 });
}
