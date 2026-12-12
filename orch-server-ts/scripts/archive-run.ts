import { pathToFileURL } from "node:url";
import postgres from "postgres";

import { runArchiveOnce, type ArchiveRunResult } from "../src/archive/archive_run.js";
import { createArchiveRunSettings, readSystemTimezone } from "../src/archive/run_settings.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve" | "resolveActive">;

export type ArchiveCliOptions = { dryRun?: boolean; maxSessions?: number; sessionIds?: string[]; now?: Date };
export type ArchiveCliOutcome = { exitCode: 0 | 1 | 2; result?: ArchiveRunResult; errorCode?: string };

export function parseArchiveCliArgs(args: readonly string[]): { options: ArchiveCliOptions } | { error: string } {
  const options: ArchiveCliOptions = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--max-sessions") {
      const value = args[++index];
      const parsed = Number(value);
      if (value === undefined || !Number.isSafeInteger(parsed) || parsed < 1) {
        return { error: "--max-sessions requires a positive integer" };
      }
      options.maxSessions = parsed;
    } else if (arg === "--session") {
      const value = args[++index];
      if (value === undefined) return { error: "--session requires a session ID" };
      if (options.sessionIds === undefined) options.sessionIds = [];
      options.sessionIds.push(value);
    } else return { error: `Unknown argument: ${String(arg)}` };
  }
  return { options };
}

export async function runArchiveCli(sql: SqlClient, options: ArchiveCliOptions = {}, storage?: Storage): Promise<ArchiveCliOutcome> {
  const { value } = await createArchiveRunSettings(async () => sql).getSettings();
  if (value.mode === "off") return { exitCode: 2, errorCode: "archive_run_off" };
  const result = await runArchiveOnce(sql, storage ?? createArchiveStorageSettings(async () => sql), {
    trigger: "cli",
    retentionDays: value.retentionDays,
    timezone: await readSystemTimezone(sql),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    ...(options.sessionIds === undefined ? {} : { sessionIds: options.sessionIds }),
    ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
  });
  return { exitCode: result.status === "failed" ? 1 : 0, result };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

async function main(): Promise<void> {
  const parsed = parseArchiveCliArgs(process.argv.slice(2));
  if ("error" in parsed) {
    process.stdout.write(`${JSON.stringify({ status: "failed", errorCode: "invalid_arguments", message: parsed.error })}\n`);
    process.exitCode = 2;
    return;
  }
  const sql = postgres(requiredEnv("DATABASE_URL"), { max: 2 });
  try {
    const outcome = await runArchiveCli(sql, parsed.options);
    process.stdout.write(`${JSON.stringify(outcome.result ?? { status: "failed", errorCode: outcome.errorCode })}\n`);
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
