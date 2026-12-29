import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import postgres from "postgres";

import { acquireTestDatabase } from "../../../packages/db-schema/scripts/test-database-lease.mjs";
type SqlClient = ReturnType<typeof postgres>;

export interface PostgresTestHarness {
  sql: SqlClient;
  cleanup(): Promise<void>;
}

export async function createPostgresTestHarness(): Promise<PostgresTestHarness> {
  countHarness("schedule.empty");
  const lease = await acquireTestDatabase();
  try {
    return await connectWithIsolatedSchema(lease.url, lease.release);
  } catch (error) {
    lease.release();
    throw error;
  }
}

async function connectWithIsolatedSchema(
  url: string,
  releaseLease: (() => void) | undefined,
): Promise<PostgresTestHarness> {
  const schema = `schedule_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const sql = postgres(url, { max: 1, idle_timeout: 1 });
  await waitForPostgres(sql);
  await sql.unsafe(`CREATE SCHEMA ${schema}`);
  await sql.unsafe(`SET search_path TO ${schema}`);
  await createMinimalScheduleSchema(sql);

  return {
    sql,
    async cleanup() {
      try {
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await sql.end();
        releaseLease?.();
      }
    },
  };
}

async function waitForPostgres(sql: SqlClient): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function createMinimalScheduleSchema(sql: SqlClient): Promise<void> {
  await sql`CREATE TABLE system_settings (setting_key TEXT PRIMARY KEY, value JSONB NOT NULL)`;
  await sql`
    CREATE TABLE sessions (
      session_id TEXT PRIMARY KEY,
      node_id TEXT,
      status TEXT,
      prompt TEXT,
      client_id TEXT,
      session_type TEXT,
      claude_session_id TEXT,
      metadata JSONB,
      last_event_id INTEGER,
      last_read_event_id INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      agent_id TEXT,
      caller_session_id TEXT,
      card_id TEXT,
      termination_reason TEXT,
      termination_event_id INTEGER
    )
  `;
  await sql`
    CREATE TABLE events (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      payload JSONB,
      dedupe_key TEXT,
      PRIMARY KEY (session_id, id)
    )
  `;
  await sql`
    CREATE TABLE soulstream_schedules (
      schedule_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('wakeup', 'cron')),
      status TEXT NOT NULL CHECK (
        status IN (
          'active',
          'dispatching',
          'firing',
          'completed',
          'cancelled',
          'failed',
          'orphaned'
        )
      ),
      prompt TEXT NOT NULL,
      source_tool TEXT NOT NULL,
      tool_use_id TEXT,
      cron_expression TEXT,
      run_once_at TIMESTAMPTZ,
      timezone TEXT NOT NULL DEFAULT 'UTC',
      recurring BOOLEAN NOT NULL DEFAULT FALSE,
      next_run_at TIMESTAMPTZ,
      last_fired_at TIMESTAMPTZ,
      fired_count INTEGER NOT NULL DEFAULT 0,
      dispatch_failure_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      claim_token TEXT,
      claimed_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE soulstream_node_heartbeats (
      node_id TEXT PRIMARY KEY,
      last_seen_at TIMESTAMPTZ NOT NULL
    )
  `;
}
