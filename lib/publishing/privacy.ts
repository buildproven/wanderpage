// @design DES-PUB-PRIVACY
import { access, readdir, readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import sharp from "sharp";

const forbidden = [/\/Users\//, /\\Users\\/i, /\.trip-output/i, /\.trip-cache/i, /OPENAI_API_KEY\s*=/i, /VERCEL_TOKEN\s*=/i];

async function walk(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => (entry.isDirectory() ? walk(join(path, entry.name)) : [join(path, entry.name)])))).flat();
}

export async function validateStaticExport(outputPath: string, secrets: string[] = []) {
  const root = resolve(outputPath),
    files = await walk(root),
    errors: string[] = [];
  for (const file of files) {
    const extension = extname(file).toLowerCase();
    if ([".webp", ".jpg", ".jpeg", ".png", ".avif"].includes(extension)) {
      const metadata = await sharp(file).metadata();
      if (metadata.exif || metadata.xmp || metadata.iptc) errors.push(`${file}: embedded metadata`);
    } else if ([".html", ".js", ".json", ".txt", ".css", ".xml"].includes(extension)) {
      const value = await readFile(file, "utf8");
      for (const pattern of forbidden) if (pattern.test(value)) errors.push(`${file}: matched ${pattern}`);
      for (const secret of secrets.filter(item => item.length > 8))
        if (value.includes(secret)) errors.push(`${file}: contains a configured secret`);
    }
  }
  return { files, errors };
}

export type PublishResult = { deployed: boolean; files: number; findings: string[] };

/** Thrown when the privacy scan blocks a deploy; the message lists every finding. */
export class PrivacyScanError extends Error {
  constructor(readonly findings: string[]) {
    super(`Privacy validation failed; nothing was deployed:\n${findings.join("\n")}`);
    this.name = "PrivacyScanError";
  }
}

/**
 * Thrown when the folder to deploy does not exist. The export writes the shareable site `out/site` only while a story is published
 * (REQ-PUB-08), so the message names that cause and the next step.
 */
export class MissingSiteError extends Error {
  constructor(readonly outputPath: string) {
    super(
      `Nothing was deployed: ${outputPath} does not exist. The shareable site out/site is written only while a story is published. ` +
        "Publish a story, then rebuild the static site and deploy again."
    );
    this.name = "MissingSiteError";
  }
}

export function configuredSecrets(env: NodeJS.ProcessEnv = process.env) {
  return [env.OPENAI_API_KEY, env.VERCEL_TOKEN].filter((value): value is string => Boolean(value));
}

/**
 * The single deploy gate: scan the static export first and call `deploy` only
 * when the scan reports no findings. Every caller (CLI, Studio, MCP) goes through here.
 */
export async function deployAfterPrivacyScan(options: {
  outputPath: string;
  deploy: () => Promise<void>;
  secrets?: string[];
}): Promise<PublishResult> {
  if (await missing(options.outputPath)) throw new MissingSiteError(options.outputPath);
  const { files, errors } = await validateStaticExport(options.outputPath, options.secrets ?? configuredSecrets());
  if (errors.length) return { deployed: false, files: files.length, findings: errors };
  await options.deploy();
  return { deployed: true, files: files.length, findings: [] };
}

/** True only when the path does not exist; any other access failure is left for the scan to raise. */
async function missing(path: string) {
  return access(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === "ENOENT"
  );
}
