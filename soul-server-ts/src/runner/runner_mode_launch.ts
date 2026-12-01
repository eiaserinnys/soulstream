import { createRequire } from "node:module";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Resolve a source or packaged runner entry without PATH lookup. */
export function resolveRunnerModeLaunch(
  moduleUrl: string, nodeExecutable: string, flag: string,
): { command: string; args: string[] } {
  const modulePath = fileURLToPath(moduleUrl);
  if (extname(modulePath) === ".ts") {
    const runnerEntry = fileURLToPath(new URL("../../runner/runner_entry.ts", moduleUrl));
    const tsxEsm = pathToFileURL(createRequire(moduleUrl).resolve("tsx/esm")).href;
    return { command: nodeExecutable, args: ["--import", tsxEsm, runnerEntry, flag] };
  }

  const moduleDirectory = dirname(modulePath);
  const runnerDirectory = basename(moduleDirectory) === "runner" || basename(modulePath) === "runner_entry.js"
    ? moduleDirectory
    : join(moduleDirectory, "runner");
  return { command: nodeExecutable, args: [join(runnerDirectory, "runner_entry.js"), flag] };
}
