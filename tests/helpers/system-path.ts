// P-NO-HOST-TOOLS (machine-setup docs/PATTERNS.md): a fixture that fakes a tool, or leaves one out, must never find the host copy.
// systemPath links every program in the system folders into one folder, except the named ones, and returns that folder for PATH.
import { mkdir, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";

export const systemFolders = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export async function systemPath(folder: string, without: string[]) {
  await mkdir(folder, { recursive: true });
  const linked = new Set<string>();
  for (const system of systemFolders) {
    const names = await readdir(system).catch(() => [] as string[]);
    for (const name of names) {
      if (without.includes(name) || linked.has(name)) continue;
      linked.add(name);
      await symlink(join(system, name), join(folder, name));
    }
  }
  return folder;
}
