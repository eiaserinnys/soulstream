import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import postgres from "postgres";

import { runRuntimeConfigImport } from "../src/system/runtime_config_import.js";
import {
  parseRuntimeConfigRecoveryArgs,
  runRuntimeConfigRecovery,
} from "../src/system/runtime_config_recovery.js";

function readEnvFile(path: string): Record<string, string | undefined> {
  if (!existsSync(path)) throw new Error(`Env file not found: ${path}`);
  return parseEnv(readFileSync(path, "utf8"));
}

function readWorkerSeed(workerSeedFile: string | undefined, workerSeedStdin: boolean): unknown {
  if (workerSeedFile !== undefined) {
    if (!existsSync(workerSeedFile)) throw new Error(`Worker seed file not found: ${workerSeedFile}`);
    return JSON.parse(readFileSync(workerSeedFile, "utf8")) as unknown;
  }
  if (!workerSeedStdin) throw new Error("--import-env requires a worker seed input.");
  return JSON.parse(readFileSync(0, "utf8")) as unknown;
}

async function main(): Promise<void> {
  const options = parseRuntimeConfigRecoveryArgs(process.argv.slice(2));
  const fileEnv = options.envFile === undefined ? {} : readEnvFile(options.envFile);
  const databaseUrl = options.envFile === undefined
    ? process.env.DATABASE_URL
    : (fileEnv.DATABASE_URL ?? process.env.DATABASE_URL);
  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    throw new Error("DATABASE_URL is required in the environment or --env-file");
  }
  let imported: { workerSeed: unknown; adminPassword?: string } | undefined;
  if (options.importEnv) {
    const workerSeed = readWorkerSeed(options.workerSeedFile, options.workerSeedStdin);
    const adminPassword = options.adminPasswordEnvFile === undefined
      ? undefined
      : readEnvFile(options.adminPasswordEnvFile).DASHBOARD_ADMIN_PASSWORD;
    imported = { workerSeed, ...(adminPassword === undefined ? {} : { adminPassword }) };
  }
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const result = imported === undefined
      ? await runRuntimeConfigRecovery(sql, options)
      : await runRuntimeConfigImport(sql, {
        env: fileEnv,
        workerSeed: imported.workerSeed,
        ...(imported.adminPassword === undefined ? {} : { adminPassword: imported.adminPassword }),
        overwrite: options.overwrite,
      });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await sql.end();
  }
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
