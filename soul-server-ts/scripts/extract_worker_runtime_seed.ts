import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseEnv as parseDotenv } from "node:util";

import { parseEnv } from "../src/config.js";
import { extractWorkerSeedPayloadFromEnv } from "../src/runtime/worker_runtime_config_source.js";

export function extractWorkerSeedPayloadJson(rawEnv: Record<string, string | undefined>): string {
  const env = parseEnv(rawEnv, { deferNonBootstrapValidation: true });
  return JSON.stringify(extractWorkerSeedPayloadFromEnv(env, rawEnv));
}

function envFilePath(argv: readonly string[]): string {
  if (argv.length !== 2 || argv[0] !== "--env-file" || !argv[1]?.trim()) {
    throw new Error("Usage: extract_worker_runtime_seed.ts --env-file <path>");
  }
  return argv[1];
}

function main(): void {
  const file = envFilePath(process.argv.slice(2));
  const rawEnv = parseDotenv(readFileSync(file, "utf8"));
  process.stdout.write(extractWorkerSeedPayloadJson(rawEnv));
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
