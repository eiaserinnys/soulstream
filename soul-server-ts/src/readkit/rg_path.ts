import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { executableCandidatesInPath, findSpawnableExecutable, inspectExecutablePath } from "@soulstream/executable-path";

const targets: Record<string, string> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "android-x64": "x86_64-unknown-linux-musl",
  "android-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

export function resolveReadkitRg(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
  resolveSdk: () => string,
): string | undefined {
  const candidates = executableCandidatesInPath("rg", env, platform, "PATH")
    .filter(candidate => platform !== "win32" || candidate.path.toLowerCase().endsWith(".exe"));
  const fromPath = findSpawnableExecutable(candidates, platform);
  if (fromPath) return realpathSync(resolve(fromPath.path));

  const triple = targets[`${platform}-${arch}`];
  if (!triple) return undefined;
  try {
    const sdkRequire = createRequire(resolveSdk());
    const codexRequire = createRequire(sdkRequire.resolve("@openai/codex/package.json"));
    const packagePlatform = platform === "android" ? "linux" : platform;
    const manifest = codexRequire.resolve(`@openai/codex-${packagePlatform}-${arch}/package.json`);
    const rg = join(dirname(manifest), "vendor", triple, "codex-path", platform === "win32" ? "rg.exe" : "rg");
    return inspectExecutablePath(rg, platform).spawnable ? realpathSync(rg) : undefined;
  } catch {
    return undefined;
  }
}

let cached: string | undefined;
let resolved = false;
export function hostReadkitRg(): string | undefined {
  if (!resolved) {
    cached = resolveReadkitRg(process.env, process.platform, process.arch, () => import.meta.resolve("@openai/codex-sdk"));
    resolved = true;
  }
  return cached;
}
