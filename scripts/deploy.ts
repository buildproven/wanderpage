// @design DES-CLI-TRIP
import { spawn } from "node:child_process";
import { join } from "node:path";
import { launchedDirectly } from "@/lib/launched-directly";
import { PrivacyScanError, deployAfterPrivacyScan } from "@/lib/publishing/privacy";
import { shareableSiteFolder } from "@/lib/static-output";

function runVercel(outputPath: string) {
  return new Promise<void>((resolve, reject) => {
    const args = ["deploy", outputPath, "-y"];
    if (process.env.VERCEL_TOKEN) args.push("--token", process.env.VERCEL_TOKEN);
    const child = spawn("vercel", args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", code => (code === 0 ? resolve() : reject(new Error(`Vercel exited with code ${code}`))));
  });
}

/**
 * Deploys `outputPath` (by default the shareable site `out/site`, which holds no Studio or demo page) to Vercel after the privacy scan passes;
 * throws `PrivacyScanError` listing every finding otherwise.
 */
export async function deploy(outputPath = join("out", shareableSiteFolder), run: (outputPath: string) => Promise<void> = runVercel) {
  const result = await deployAfterPrivacyScan({ outputPath, deploy: () => run(outputPath) });
  if (!result.deployed) throw new PrivacyScanError(result.findings);
  return result;
}
if (launchedDirectly(import.meta.url)) {
  try {
    await deploy();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
