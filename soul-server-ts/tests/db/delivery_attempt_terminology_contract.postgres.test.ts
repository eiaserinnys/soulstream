import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  hasTestDatabaseResource,
  provisionTestDatabase,
  type TestDatabaseLease,
} from "../scripts/database_test_harness.js";
import {
  readAttemptColumnShape,
  readFunctionBodies,
  readSupersededDelivery,
} from "./delivery_attempt_terminology_harness.js";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SCHEMA_PATH = join(REPOSITORY_ROOT, "packages/db-schema/sql/schema.sql");

const DELIVERY_SOURCE_FILES = [
  "orch-server-ts/src/control_plane/persistence_host_routes.ts",
  "orch-server-ts/src/control_plane/repositories/session_delivery_attempt_repository.ts",
  "orch-server-ts/src/control_plane/repositories/session_delivery_notification_repository.ts",
  "orch-server-ts/src/control_plane/repositories/session_delivery_recovery_repository.ts",
  "orch-server-ts/src/control_plane/repositories/session_delivery_repository.ts",
  "orch-server-ts/src/execute/execute_proxy_payloads.ts",
  "orch-server-ts/src/production.ts",
  "orch-server-ts/src/runtime/live_execute_proxy_route_provider.ts",
  "orch-server-ts/src/session/session_action_command_payloads.ts",
  "soul-server-ts/src/control_plane/persistence_host_clients.ts",
  "soul-server-ts/src/task/completion_delivery_coordinator.ts",
  "soul-server-ts/src/task/completion_notifier.ts",
  "soul-server-ts/src/task/delivery_row_intervention.ts",
  "soul-server-ts/src/task/notification_receipt_projection.ts",
  "soul-server-ts/src/task/queued_delivery_transcript_recovery.ts",
  "soul-server-ts/src/task/session_delivery_notification_recovery.ts",
  "soul-server-ts/src/task/task_delivery_ledger_gate.ts",
  "soul-server-ts/src/task/task_intervention_route.ts",
  "soul-server-ts/src/task/task_manager.ts",
  "soul-server-ts/src/task/task_models.ts",
] as const;

const RETIRED_DELIVERY_TERMS = [
  "DEFAULT_NOTIFICATION_LEASE_MS",
  "TRANSCRIPT_LEASE_MS",
  "deliveryLeaseOwner",
  "delivery_lease_owner",
  "requiredLeaseOwner",
  "attempt_lease_owner",
  "claimForTarget",
  "retryLeasedDelivery",
  "releaseExpiredDeliveryLeases",
  "releaseExpiredLeases",
  "claim_for_target",
  "retry_leased_delivery",
  "release_expired_delivery_leases",
  "release_expired_notification_leases",
  "delivery lease expired",
  "delivery lease",
  "notification lease",
  "dispatch lease",
  "admission lease",
  "claim lease",
  "leased delivery",
  "delivery ownership",
  "ownership collision",
  "ownership retries",
  "OWNERSHIP_CONFLICT_RETRY_MAX_DELAY_MS",
  "LEASE_OWNER",
  "delivery_lease_expires_at",
  "notification_lease_owner",
  "notification_lease_expires_at",
  "ms lease",
] as const;

const RETIRED_GENERIC_ATTEMPT_TERMS = [
  "leaseOwner",
  "leaseExpiresAt",
  "leaseMs",
] as const;

function findTerms(source: string, terms: readonly string[]): string[] {
  return terms.filter((term) => source.includes(term));
}

function readSources(directory: string): Array<{ path: string; source: string }> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return readSources(path);
    if (!entry.isFile() || !/\.(?:ts|mjs)$/.test(entry.name)) return [];
    if (entry.name.startsWith("delivery_attempt_terminology_")) return [];
    return [{ path, source: readFileSync(path, "utf8") }];
  });
}

describe("Wave 4 delivery attempt terminology", () => {
  it("proves the retired-name detector catches an injected violation", () => {
    expect(findTerms("deliveryLeaseOwner leaseMs", [
      ...RETIRED_DELIVERY_TERMS,
      ...RETIRED_GENERIC_ATTEMPT_TERMS,
    ])).toEqual(["deliveryLeaseOwner", "leaseMs"]);
  });

  it("removes delivery lease and ownership terminology from runtime contracts", () => {
    const broadSources = [
      ...readSources(join(REPOSITORY_ROOT, "orch-server-ts/src")),
      ...readSources(join(REPOSITORY_ROOT, "orch-server-ts/tests")),
      ...readSources(join(REPOSITORY_ROOT, "soul-server-ts/src")),
      ...readSources(join(REPOSITORY_ROOT, "soul-server-ts/tests")),
      ...readSources(join(REPOSITORY_ROOT, "scripts/lab-node")),
    ];
    const retiredViolations = broadSources.flatMap(({ path, source }) =>
      findTerms(source, RETIRED_DELIVERY_TERMS).map((term) => ({ path, term }))
    );
    const genericViolations = DELIVERY_SOURCE_FILES.flatMap((path) => {
      const source = readFileSync(join(REPOSITORY_ROOT, path), "utf8");
      return findTerms(source, RETIRED_GENERIC_ATTEMPT_TERMS)
        .map((term) => ({ path, term }));
    });

    expect(retiredViolations).toEqual([]);
    expect(genericViolations).toEqual([]);
  });

  it("keeps the canonical delivery schema on attempt terminology", () => {
    const schema = readFileSync(SCHEMA_PATH, "utf8");
    // This contract owns delivery tables; independent orchestration leases retain their own names.
    const deliveryTables = [...schema.matchAll(
      /^CREATE TABLE IF NOT EXISTS (?:session_deliveries|session_delivery_notification_outbox|session_delivery_attempts) \([\s\S]*?^\);/gm,
    )];
    expect(deliveryTables).toHaveLength(3);
    const deliverySchema = deliveryTables.map(([definition]) => definition).join("\n");

    expect(deliverySchema).not.toMatch(/\blease_owner\b|\blease_expires_at\b/);
    expect(deliverySchema).toContain("attempt_token");
    expect(deliverySchema).toContain("attempt_expires_at");
  });
});

const describeWithPostgres = hasTestDatabaseResource() ? describe : describe.skip;

describeWithPostgres.sequential("delivery attempt terminology current schema", () => {
  let database: TestDatabaseLease;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    database = await provisionTestDatabase({
      prefix: "delivery_attempt_086",
      dockerUser: "delivery_attempt_test",
      dockerPassword: "delivery_attempt_test",
      dockerDatabase: "delivery_attempt_test_db",
    });
    sql = postgres(database.url, { max: 1, idle_timeout: 1 });
    await sql.unsafe("CREATE SCHEMA fresh; SET search_path TO fresh");
    await sql.unsafe(readFileSync(SCHEMA_PATH, "utf8"));
    await sql`INSERT INTO users (email, is_admin) VALUES ('harness-owner@example.test', TRUE)`;
  }, 45_000);

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await database?.cleanup();
  });

  it("exposes only attempt columns and attempt-named function bodies", async () => {
    expect(await readAttemptColumnShape(sql, "fresh")).toEqual([
      { table_name: "session_deliveries", column_name: "attempt_expires_at", data_type: "timestamp with time zone", is_nullable: "YES" },
      { table_name: "session_deliveries", column_name: "attempt_token", data_type: "text", is_nullable: "YES" },
      { table_name: "session_delivery_attempts", column_name: "attempt_token", data_type: "text", is_nullable: "YES" },
      { table_name: "session_delivery_notification_outbox", column_name: "attempt_expires_at", data_type: "timestamp with time zone", is_nullable: "YES" },
      { table_name: "session_delivery_notification_outbox", column_name: "attempt_token", data_type: "text", is_nullable: "YES" },
    ]);

    const leaseColumns = await sql<Array<{ table_name: string; column_name: string }>>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'fresh'
        AND table_name IN (
          'session_deliveries', 'session_delivery_notification_outbox', 'session_delivery_attempts'
        )
        AND column_name IN ('lease_owner', 'lease_expires_at')
    `;
    expect(leaseColumns).toEqual([]);

    const bodies = await readFunctionBodies(sql, "fresh");
    expect(bodies.map((row) => row.routine_name)).toEqual([
      "session_apply_running_transition",
      "session_record_execution_registration",
    ]);
    for (const body of bodies) {
      expect(String(body.routine_definition)).not.toMatch(/\blease_owner\b|\blease_expires_at\b/);
      expect(String(body.routine_definition)).toContain("attempt_token");
    }
  });

  it("supersedes an unconsumed delivery attempt on running and registration transitions", async () => {
    await sql`
      INSERT INTO sessions (
        created_by_user_id, session_id, status, termination_reason, termination_detail,
        review_state, last_assistant_text, termination_event_id,
        execution_registration_id, execution_command_id, updated_at, last_event_id
      ) VALUES (
        creation_owner(NULL, NULL), 'source-1', 'completed', 'completed', 'done',
        'not_required', 'finished', 7,
        NULL, NULL, '2030-01-03T00:00:00.000Z', 7
      )
    `;
    await sql`
      INSERT INTO sessions (created_by_user_id, session_id, status) VALUES (creation_owner(NULL, NULL), 'target-1', 'running')
    `;
    await sql`
      INSERT INTO session_deliveries (
        delivery_id, target_session_id, relation_key, payload_hash,
        intent, state, aggregate_state,
        attempt_token, attempt_expires_at, source_session_id, source,
        producer_kind, producer_terminal_revision
      ) VALUES (
        'delivery-1', 'target-1', 'relation-1', 'hash-1',
        'completion_notification', 'claimed', 'pending',
        'delivery-token', '2030-01-01T00:00:00.000Z', 'source-1',
        'completion_notifier', 'child_session', '7'
      )
    `;
    const [runningTransition] = await sql<Array<Record<string, unknown>>>`
      SELECT * FROM session_apply_running_transition(
        'source-1', 'not_required', 7, TRUE, '2030-01-04T00:00:00.000Z'
      )
    `;
    expect(runningTransition).toMatchObject({ applied: true, status: "running" });
    expect(await readSupersededDelivery(sql)).toMatchObject({
      aggregate_state: "consumed",
      attempt_token: null,
      attempt_expires_at: null,
    });

    await sql`
      UPDATE sessions
      SET status = 'completed', termination_reason = 'completed',
          termination_detail = 'done again', termination_event_id = 8,
          execution_registration_id = NULL, execution_command_id = NULL
      WHERE session_id = 'source-1'
    `;
    await sql`
      UPDATE session_deliveries
      SET state = 'claimed', aggregate_state = 'pending',
          consumed_at = NULL, consumed_reason = NULL, superseded_at = NULL,
          superseded_terminal_revision = NULL,
          producer_terminal_revision = '8', attempt_token = 'second-token',
          attempt_expires_at = '2030-01-05T00:00:00.000Z'
      WHERE delivery_id = 'delivery-1'
    `;
    const [registrationTransition] = await sql<Array<Record<string, unknown>>>`
      SELECT * FROM session_record_execution_registration(
        'source-1', 'registration-1', 'command-1', 'not_required',
        8, TRUE, '2030-01-06T00:00:00.000Z'
      )
    `;
    expect(registrationTransition).toMatchObject({
      applied: true,
      execution_registration_id: "registration-1",
      execution_command_id: "command-1",
      status: "running",
    });
    expect(await readSupersededDelivery(sql)).toMatchObject({
      aggregate_state: "consumed",
      attempt_token: null,
      attempt_expires_at: null,
    });
  }, 45_000);

  it("has no retired projection trigger and indexes recovery on attempt expiry", async () => {
    const retiredProjectionTrigger = await sql<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM pg_trigger
      WHERE tgname = 'trg_session_discard_notification_projection'
        AND NOT tgisinternal
    `;
    expect(retiredProjectionTrigger).toEqual([{ count: 0 }]);

    const indexDefinitions = await sql<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'fresh'
        AND indexname IN (
          'idx_session_deliveries_recovery',
          'idx_session_delivery_notification_recovery'
        )
      ORDER BY indexname
    `;
    expect(indexDefinitions).toHaveLength(2);
    expect(indexDefinitions.map((row) => row.indexdef).join("\n"))
      .not.toContain("lease_expires_at");
    expect(indexDefinitions.map((row) => row.indexdef).join("\n"))
      .toContain("attempt_expires_at");
  });
});
