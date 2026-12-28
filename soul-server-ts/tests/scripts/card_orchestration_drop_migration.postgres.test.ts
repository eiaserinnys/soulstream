import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  hasTestDatabaseResource,
  provisionTestDatabase,
  type TestDatabaseLease,
} from "./database_test_harness.js";

const SCHEMA_PATH = fileURLToPath(
  new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url),
);
const MIGRATION_PATH = fileURLToPath(
  new URL("../../../packages/db-schema/sql/migrations/014_drop_card_orchestration.sql", import.meta.url),
);

const describeWithPostgres = hasTestDatabaseResource() ? describe : describe.skip;

describeWithPostgres("card orchestration ledger drop migration", () => {
  let lease: TestDatabaseLease;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    lease = await provisionTestDatabase({
      prefix: "card_orchestration_drop",
      dockerUser: "card_orchestration_drop",
      dockerPassword: "card_orchestration_drop",
      dockerDatabase: "card_orchestration_drop_test_db",
    });
    sql = postgres(lease.url, { max: 1, idle_timeout: 1, onnotice: () => {} });
    await sql.unsafe(readFileSync(SCHEMA_PATH, "utf8"));
  }, 60_000);

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await lease?.cleanup();
  });

  it("drops the ledger tables, setting row and profile column while keeping neighbors", async () => {
    const freshTables = await sql<Array<{ name: string | null }>>`
      SELECT to_regclass('public.card_orchestration_runs')::text AS name
      UNION ALL SELECT to_regclass('public.card_orchestration_dispatches')::text
      UNION ALL SELECT to_regclass('public.card_orchestration_state')::text
    `;
    expect(freshTables.map((row) => row.name)).toEqual([null, null, null]);
    expect(await sql`
      SELECT 1 FROM system_settings WHERE setting_key='card_orchestration'
    `).toEqual([]);
    expect(await sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='agent_profiles'
        AND column_name='dedicated_purpose'
    `).toEqual([]);

    await sql.unsafe(`
      CREATE TABLE card_orchestration_state (
        id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(id),
        last_decision_input_hash TEXT,
        state TEXT NOT NULL DEFAULT 'off', reason TEXT,
        provision_id TEXT, provision_request JSONB, resolved_folder_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE card_orchestration_runs (
        id TEXT PRIMARY KEY, policy_version INTEGER NOT NULL,
        input_hash TEXT NOT NULL, snapshot JSONB NOT NULL, input_context JSONB NOT NULL DEFAULT '{}',
        target JSONB NOT NULL, session_id TEXT NOT NULL UNIQUE,
        execution_token TEXT NOT NULL, execution_claimed BOOLEAN NOT NULL DEFAULT FALSE,
        lease_token TEXT NOT NULL, lease_expires_at TIMESTAMPTZ NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('reserved','judging','decided','completed','blocked','cancelled')),
        attempt INTEGER NOT NULL DEFAULT 1, retry_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        decision JSONB, decision_event_id BIGINT, instructions_revision TEXT, reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE card_orchestration_dispatches (
        run_id TEXT NOT NULL REFERENCES card_orchestration_runs(id), card_id TEXT NOT NULL,
        session_id TEXT NOT NULL, node_id TEXT NOT NULL, input JSONB NOT NULL,
        launch_token TEXT NOT NULL, launch_accepted BOOLEAN NOT NULL DEFAULT FALSE,
        launch_deadline TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '2 minutes',
        state TEXT NOT NULL CHECK(state IN ('admitted','launching','running','rejected')),
        reason TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY(run_id,card_id)
      );
      INSERT INTO card_orchestration_state(id,state) VALUES(TRUE,'off');
      INSERT INTO card_orchestration_runs(id,policy_version,input_hash,snapshot,target,session_id,execution_token,lease_token,lease_expires_at,state)
        VALUES('legacy-run',1,'hash','{}','{}','legacy-session','execution-token','lease-token',NOW()+INTERVAL '1 hour','decided');
      INSERT INTO card_orchestration_dispatches(run_id,card_id,session_id,node_id,input,launch_token,state)
        VALUES('legacy-run','legacy-card','legacy-session','legacy-node','{}','launch-token','admitted');
      INSERT INTO system_settings(setting_key,value,updated_by)
        VALUES('card_orchestration','{"enabled":true}'::jsonb,'test')
        ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value;
      ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS dedicated_purpose TEXT
        CHECK (dedicated_purpose IN ('card_orchestration_decision'));
      INSERT INTO agent_profiles(agent_id,name,dedicated_purpose)
        VALUES('legacy-profile','Legacy profile','card_orchestration_decision');
    `);

    await sql.unsafe(readFileSync(MIGRATION_PATH, "utf8"));

    const tables = await sql<Array<{ name: string | null }>>`
      SELECT to_regclass('public.card_orchestration_runs')::text AS name
      UNION ALL SELECT to_regclass('public.card_orchestration_dispatches')::text
      UNION ALL SELECT to_regclass('public.card_orchestration_state')::text
    `;
    expect(tables.map((row) => row.name)).toEqual([null, null, null]);
    const settings = await sql<Array<{ setting_key: string }>>`
      SELECT setting_key FROM system_settings
      WHERE setting_key IN ('card_orchestration','card_dispatch')
      ORDER BY setting_key
    `;
    expect(settings).toEqual([{ setting_key: "card_dispatch" }]);
    const columns = await sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='agent_profiles'
        AND column_name='dedicated_purpose'
    `;
    expect(columns).toEqual([]);
    expect(await sql`
      SELECT agent_id,name FROM agent_profiles WHERE agent_id='legacy-profile'
    `).toEqual([{ agent_id: "legacy-profile", name: "Legacy profile" }]);
  });
});
