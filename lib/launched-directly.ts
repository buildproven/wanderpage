// @design DES-CLI-LAUNCH
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * True when `node <launchPath>` started the module at `moduleUrl`. Node gives a module its real path but leaves `process.argv[1]` as it was
 * typed, so both sides are resolved: comparing them as they are makes a command started through a symlinked project do nothing.
 */
export function launchedDirectly(moduleUrl: string, launchPath = process.argv[1]) {
  return launchPath !== undefined && existsSync(launchPath) && realpathSync(launchPath) === realpathSync(fileURLToPath(moduleUrl));
}
