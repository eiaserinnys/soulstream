import { pathToFileURL } from "node:url";
import postgres from "postgres";

import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { verifyArchiveOnce, type ArchiveVerifyResult } from "../src/archive/verify.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;

export type ArchiveVerifyCliOptions = { sample?: number };
export type ArchiveVerifyCliOutcome = { exitCode: 0 | 1 | 2; result?: ArchiveVerifyResult; errorCode?: string; message?: string };

export function parseArchiveVerifyArgs(args: readonly string[]): { options: ArchiveVerifyCliOptions } | { error: string } {
  const options: ArchiveVerifyCliOptions = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--sample") {
      const value = args[++index];
      const parsed = Number(value);
      if (value === undefined || !Number.isSafeInteger(parsed) || parsed < 0) {
        return { error: "--sample requires a non-negative integer" };
      }
      options.sample = parsed;
    } else return { error: `Unknown argument: ${String(arg)}` };
  }
  return { options };
}

export async function runVerifyCli(sql: SqlClient, args: readonly string[], storage?: Storage): Promise<ArchiveVerifyCliOutcome> {
  const parsed = parseArchiveVerifyArgs(args);
  if ("error" in parsed) return { exitCode: 2, errorCode: "invalid_arguments", message: parsed.error };
  const result = await verifyArchiveOnce(sql, storage ?? createArchiveStorageSettings(async () => sql), {
    trigger: "cli",
    ...(parsed.options.sample === undefined ? {} : { sample: parsed.options.sample }),
  });
  return { exitCode: result.status === "succeeded" ? 0 : 1, result };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

async function main(): Promise<void> {
  const parsed = parseArchiveVerifyArgs(process.argv.slice(2));
  if ("error" in parsed) {
    process.stdout.write(`${JSON.stringify({ status: "failed", errorCode: "invalid_arguments", message: parsed.error })}\n`);
    process.exitCode = 2;
    return;
  }
  const sql = postgres(requiredEnv("DATABASE_URL"), { max: 2 });
  try {
    const outcome = await runVerifyCli(sql, process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(outcome.result ?? { status: "failed", errorCode: outcome.errorCode, message: outcome.message })}\n`);
    process.exitCode = outcome.exitCode;
  } finally {
    await sql.end();
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
