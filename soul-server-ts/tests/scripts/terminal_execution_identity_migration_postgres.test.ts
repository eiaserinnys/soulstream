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

const describeWithPostgres = hasTestDatabaseResource() ? describe : describe.skip;

describeWithPostgres("terminal execution identity current schema", () => {
  let lease: TestDatabaseLease;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    lease = await provisionTestDatabase({
      prefix: "terminal_identity_upgrade",
      dockerUser: "terminal_identity_test",
      dockerPassword: "terminal_identity_test",
      dockerDatabase: "terminal_identity_test_db",
    });
    sql = postgres(lease.url, { max: 1, idle_timeout: 1, onnotice: () => {} });
    await sql.unsafe("CREATE SCHEMA terminal_identity; SET search_path TO terminal_identity");
    await sql.unsafe(readFileSync(SCHEMA_PATH, "utf8"));
  }, 60_000);

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await lease?.cleanup();
  });

  it("has no retired ownership table or terminal identity retirement functions", async () => {
    const [table] = await sql<Array<{ name: string | null }>>`
      SELECT to_regclass('session_execution_ownerships')::text AS name
    `;
    expect(table?.name).toBeNull();

    const functions = await sql<Array<{ name: string }>>`
      SELECT proname AS name FROM pg_proc
      WHERE pronamespace = current_schema()::regnamespace
        AND proname IN (
          'session_retire_recorded_terminal_execution_identity',
          'session_retire_terminal_execution_ownership'
        )
    `;
    expect(functions).toEqual([]);
  });

  it("keeps only the registration and command identity columns on sessions", async () => {
    const columns = await sql<Array<{ name: string }>>`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'sessions' AND column_name LIKE 'execution\\_%'
      ORDER BY column_name
    `;
    expect(columns.map((column) => column.name)).toEqual([
      "execution_command_id",
      "execution_registration_id",
    ]);
  });
});
