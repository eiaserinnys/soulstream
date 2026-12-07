import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { classifyMigrationSql } from "../../packages/db-schema/scripts/migration-additive.mjs";
import {
  canonicalSchemaPath,
  loadMigrationManifest,
  migrationSha256,
} from "../../packages/db-schema/scripts/migration-contract.mjs";

const MIGRATION_ID = "002_u03a_performance_indexes.sql";
const EVENTS_INDEX =
  "CREATE INDEX IF NOT EXISTS idx_events_event_type_created_at_id ON events (event_type, created_at, id) INCLUDE (session_id);";
const SESSIONS_INDEX =
  "CREATE INDEX IF NOT EXISTS idx_sessions_folder_updated ON sessions (folder_id, updated_at DESC, session_id DESC);";
const RETAINED_EVENTS_INDEX =
  "CREATE INDEX IF NOT EXISTS idx_events_event_type_cover ON events USING btree (event_type) INCLUDE (session_id, id, created_at);";

const flatten = (sql: string) => sql.replace(/\s+/g, " ").trim();

async function loadPerformanceMigration() {
  const migrations = await loadMigrationManifest();
  const migration = migrations.find((entry) => entry.id === MIGRATION_ID);
  if (!migration) throw new Error(`${MIGRATION_ID} is not registered in the migration manifest`);
  return { migrations, migration };
}

describe("U03a performance indexes", () => {
  it("registers the migration after the baseline with its normalized checksum", async () => {
    const { migrations, migration } = await loadPerformanceMigration();

    expect(migrations.slice(0, 2).map((entry) => entry.id)).toEqual(["001_baseline.sql", MIGRATION_ID]);
    expect(migration.ordinal).toBe(2);
    expect(migration.sha256).toBe(migrationSha256(migration.sql));
  });

  it("stays additive so the release keeps services running", async () => {
    const { migration } = await loadPerformanceMigration();

    expect(classifyMigrationSql(migration.sql)).toEqual({ additive: true, offending: null });
  });

  it("defines the same two indexes for upgraded and fresh databases and keeps the covering index", async () => {
    const { migration } = await loadPerformanceMigration();
    const schema = flatten(await readFile(canonicalSchemaPath, "utf8"));

    expect(flatten(migration.sql)).toBe(`${EVENTS_INDEX} ${SESSIONS_INDEX}`);
    expect(schema).toContain(EVENTS_INDEX);
    expect(schema).toContain(SESSIONS_INDEX);
    expect(schema).toContain(RETAINED_EVENTS_INDEX);
  });
});
