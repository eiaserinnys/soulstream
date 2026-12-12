import type { SqlClient } from "../control_plane/control_plane_types.js";
import { zonedDate, zonedMidnight } from "../usage/system_timezone.js";
import { runArchiveOnce, type ArchiveRunResult } from "./archive_run.js";
import { isArchiveScheduleDue, isArchiveVerifyDue, nextArchiveRunAt } from "./run_schedule.js";
import { ArchiveRunSettingsError, createArchiveRunSettings, type ArchiveRunSettingsView } from "./run_settings.js";
import type { createArchiveStorageSettings } from "./settings.js";
import { verifyArchiveOnce, type ArchiveVerifyResult } from "./verify.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve" | "resolveActive">;
type RunInput = { dryRun?: boolean; maxSessions?: number; now?: Date };
type VerifyInput = { sample?: number; now?: Date };

export type ArchiveRunTrigger = "schedule" | "api" | "cli";
export type ArchiveRunView = {
  id: number;
  trigger: string;
  status: string;
  startedAt: Date | string | null;
  finishedAt: Date | string | null;
  summary: unknown;
  errorCode: string | null;
};
export type ArchiveRunStatusView = {
  settings: ArchiveRunSettingsView;
  running: boolean;
  nextRunAt: string | null;
  recentRuns: ArchiveRunView[];
  lastVerify: ArchiveRunView | null;
  totals: { sessions: number; parts: number; compressedBytes: number; thawedSessions: number };
};

export type ArchiveRunServiceOptions = {
  sql: SqlClient;
  storage: Storage;
  systemTimezone: () => string;
  now?: () => Date;
  onRunError?: (error: unknown) => void;
};

type RunRow = {
  id: number | bigint | string;
  trigger: string;
  status: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  summary: unknown;
  error_code: string | null;
};

const runView = (row: RunRow): ArchiveRunView => ({
  id: Number(row.id), trigger: row.trigger, status: row.status, startedAt: row.started_at,
  finishedAt: row.finished_at, summary: row.summary, errorCode: row.error_code,
});

export function createArchiveRunService(options: ArchiveRunServiceOptions) {
  const runSettings = createArchiveRunSettings(async () => options.sql);
  let active: Promise<ArchiveRunResult> | undefined;
  let activeVerify: Promise<ArchiveVerifyResult> | undefined;

  function start(trigger: ArchiveRunTrigger, input: RunInput, retentionDays: number): Promise<ArchiveRunResult> {
    const now = input.now ?? options.now?.() ?? new Date();
    const running = runArchiveOnce(options.sql, options.storage, {
      trigger, retentionDays, timezone: options.systemTimezone(), now,
      ...(input.maxSessions === undefined ? {} : { maxSessions: input.maxSessions }),
      ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
    });
    let tracked: Promise<ArchiveRunResult>;
    tracked = running.finally(() => { if (active === tracked) active = undefined; });
    active = tracked;
    return tracked;
  }

  function startVerify(trigger: ArchiveRunTrigger, input: VerifyInput): Promise<ArchiveVerifyResult> {
    const now = input.now ?? options.now?.() ?? new Date();
    const running = verifyArchiveOnce(options.sql, options.storage, {
      trigger, now,
      ...(input.sample === undefined ? {} : { sample: input.sample }),
    });
    let tracked: Promise<ArchiveVerifyResult>;
    tracked = running.finally(() => { if (activeVerify === tracked) activeVerify = undefined; });
    activeVerify = tracked;
    return tracked;
  }

  async function verifyNow(input: { sample?: unknown }): Promise<{ status: "started" }> {
    const { value } = await runSettings.getSettings();
    if (value.mode === "off") throw new ArchiveRunSettingsError(409, "archive_run_off", "Archive runs are disabled");
    let sample: number | undefined;
    if (input.sample !== undefined) {
      if (typeof input.sample !== "number" || !Number.isSafeInteger(input.sample) || input.sample < 0) {
        throw new ArchiveRunSettingsError(400, "archive_run_invalid", "sample must be a non-negative integer");
      }
      sample = input.sample;
    }
    if (activeVerify) throw new ArchiveRunSettingsError(409, "already_running", "An archive verification is already in progress");
    const started = startVerify("api", sample === undefined ? {} : { sample });
    void started.catch((error: unknown) => options.onRunError?.(error));
    return { status: "started" };
  }

  async function runVerifyScheduled(at?: Date): Promise<ArchiveVerifyResult | null> {
    if (activeVerify) return null;
    const now = at ?? options.now?.() ?? new Date();
    const timezone = options.systemTimezone();
    const { value } = await runSettings.getSettings();
    if (value.mode === "off") return null;
    const rows = await options.sql`SELECT started_at, status FROM archive_runs
      WHERE kind='verify' AND status <> 'interrupted' ORDER BY started_at DESC LIMIT 10`;
    const runs = rows.map(row => ({ startedAt: row.started_at as Date, status: String(row.status) }));
    if (!isArchiveVerifyDue(value, now, timezone, runs)) return null;
    return await startVerify("schedule", { now });
  }

  function validate(input: RunInput): void {
    if (input.maxSessions !== undefined && (!Number.isSafeInteger(input.maxSessions) || input.maxSessions < 1)) {
      throw new ArchiveRunSettingsError(400, "archive_run_invalid", "maxSessions must be a positive integer");
    }
    if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") {
      throw new ArchiveRunSettingsError(400, "archive_run_invalid", "dryRun must be a boolean");
    }
  }

  async function prepare(input: RunInput): Promise<number> {
    const { value } = await runSettings.getSettings();
    if (value.mode === "off") throw new ArchiveRunSettingsError(409, "archive_run_off", "Archive runs are disabled");
    validate(input);
    if (active) throw new ArchiveRunSettingsError(409, "already_running", "An archive run is already in progress");
    return value.retentionDays;
  }

  async function run(trigger: ArchiveRunTrigger, input: RunInput = {}): Promise<ArchiveRunResult> {
    return await start(trigger, input, await prepare(input));
  }

  async function runScheduled(at?: Date): Promise<ArchiveRunResult | null> {
    if (active) return null;
    const now = at ?? options.now?.() ?? new Date();
    const timezone = options.systemTimezone();
    const { value } = await runSettings.getSettings();
    if (value.mode !== "internal") return null;
    const rows = await options.sql`SELECT started_at, status FROM archive_runs
      WHERE kind='archive' AND trigger='schedule' AND started_at >= ${zonedMidnight(zonedDate(now, timezone), timezone)}`;
    const runs = rows.map(row => ({ startedAt: row.started_at as Date, status: String(row.status) }));
    if (!isArchiveScheduleDue(value, now, timezone, runs)) return null;
    try { return await run("schedule", { now }); }
    catch (error) {
      if (error instanceof ArchiveRunSettingsError && (error.code === "already_running" || error.code === "archive_run_off")) return null;
      throw error;
    }
  }

  async function runNow(input: { dryRun?: unknown; maxSessions?: unknown }): Promise<{ status: "completed" | "started"; result?: ArchiveRunResult }> {
    const dryRun = input.dryRun;
    if (dryRun !== undefined && typeof dryRun !== "boolean") {
      throw new ArchiveRunSettingsError(400, "archive_run_invalid", "dryRun must be a boolean");
    }
    let maxSessions: number | undefined;
    if (input.maxSessions !== undefined) {
      if (typeof input.maxSessions !== "number" || !Number.isSafeInteger(input.maxSessions) || input.maxSessions < 1) {
        throw new ArchiveRunSettingsError(400, "archive_run_invalid", "maxSessions must be a positive integer");
      }
      maxSessions = input.maxSessions;
    }
    if (dryRun === true) {
      return { status: "completed", result: await run("api", { dryRun: true, ...(maxSessions === undefined ? {} : { maxSessions }) }) };
    }
    const runInput = maxSessions === undefined ? {} : { maxSessions };
    const started = start("api", runInput, await prepare(runInput));
    void started.catch((error: unknown) => options.onRunError?.(error));
    return { status: "started" };
  }

  async function getStatus(): Promise<ArchiveRunStatusView> {
    const settings = await runSettings.getSettings();
    const [latest] = await options.sql`SELECT status FROM archive_runs WHERE kind='archive' ORDER BY id DESC LIMIT 1`;
    const recent = await options.sql`SELECT id, trigger, status, started_at, finished_at, summary, error_code
      FROM archive_runs WHERE kind='archive' ORDER BY id DESC LIMIT 10`;
    const [verify] = await options.sql`SELECT id, trigger, status, started_at, finished_at, summary, error_code
      FROM archive_runs WHERE kind='verify' ORDER BY id DESC LIMIT 1`;
    const [totals] = await options.sql`SELECT count(DISTINCT session_id)::int AS sessions, count(*)::int AS parts,
      coalesce(sum(compressed_bytes),0)::bigint AS compressed_bytes,
      count(DISTINCT session_id) FILTER (WHERE state='thawed')::int AS thawed_sessions
      FROM session_event_archives WHERE state IN ('committed','thawed')`;
    return {
      settings,
      running: latest?.status === "running",
      nextRunAt: nextArchiveRunAt(settings.value, options.now?.() ?? new Date(), options.systemTimezone()),
      recentRuns: recent.map(row => runView(row as RunRow)),
      lastVerify: verify ? runView(verify as RunRow) : null,
      totals: {
        sessions: Number(totals!.sessions), parts: Number(totals!.parts),
        compressedBytes: Number(totals!.compressed_bytes), thawedSessions: Number(totals!.thawed_sessions),
      },
    };
  }

  return { getSettings: runSettings.getSettings, updateSettings: runSettings.updateSettings, runNow, getStatus, runScheduled, verifyNow, runVerifyScheduled };
}
