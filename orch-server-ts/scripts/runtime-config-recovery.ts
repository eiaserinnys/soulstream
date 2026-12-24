import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import postgres from "postgres";

import {
  parseRuntimeConfigRecoveryArgs,
  runRuntimeConfigRecovery,
} from "../src/system/runtime_config_recovery.js";

async function main(): Promise<void> {
  const options = parseRuntimeConfigRecoveryArgs(process.argv.slice(2));
  const fileEnv = options.envFile === undefined
    ? {}
    : (() => {
      if (!existsSync(options.envFile)) {
        throw new Error(`Env file not found: ${options.envFile}`);
      }
      return parseEnv(readFileSync(options.envFile, "utf8"));
    })();
  const databaseUrl = options.envFile === undefined
    ? process.env.DATABASE_URL
    : (fileEnv.DATABASE_URL ?? process.env.DATABASE_URL);
  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    throw new Error("DATABASE_URL is required in the environment or --env-file");
  }
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const result = await runRuntimeConfigRecovery(sql, options);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await sql.end();
  }
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
