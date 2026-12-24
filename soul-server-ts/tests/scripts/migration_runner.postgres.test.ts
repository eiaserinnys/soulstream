import { checkAtomConstraints, expectEmptyAtomTables } from "./atom_schema_checks.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";

import {
  hasTestDatabaseResource,
  provisionTestDatabase,
  type TestDatabaseLease,
} from "./database_test_harness.js";

import {
  LEGACY_V1_LEDGER_DIGEST,
  computeLedgerDigest,
  type MigrationLedgerRow,
} from "../../../packages/db-schema/scripts/migration-contract.mjs";
import { readMigrationPlan } from "../../../packages/db-schema/scripts/migrate.mjs";
import { seedLegacyV1Ledger } from "../../../packages/db-schema/tests/fixtures/legacy_v1_ledger.mjs";

import { makeTempDirSync } from "../helpers/temp_dir.js";


const MIGRATE = fileURLToPath(
  new URL("../../../packages/db-schema/scripts/migrate.mjs", import.meta.url),
);
const RELEASE_EXECUTOR = fileURLToPath(
  new URL("../../../packages/db-schema/scripts/release-executor.mjs", import.meta.url),
);
const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const MIGRATIONS = join(REPOSITORY_ROOT, "packages/db-schema/sql/migrations");
const TEST_USER = "migration_runner_test";
const TEST_PASSWORD = "migration_runner_secret";
const TEST_DB = "migration_runner_test_db";
// Four 60s child-process limits total 240s; 300s lets them fail first.
const DATABASE_TEST_TIMEOUT_MS = 300_000;

const migrationManifest = JSON.parse(readFileSync(
  new URL("../../../packages/db-schema/migration-manifest.json", import.meta.url),
  "utf8",
)) as { migrations: Array<{ id: string; sha256: string }> };

const databaseLeases: TestDatabaseLease[] = [];
const tempDirs: string[] = [];
const itWithDatabase = hasTestDatabaseResource()
  ? it
  : it.skip;

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const lease of databaseLeases.splice(0)) await lease.cleanup();
});

describe.sequential("versioned migration runner", () => {
  itWithDatabase("adds the hosted MCP flag to existing OIDC clients and preserves it on replay", async () => {
    const sql = await initializeDatabase();
    const migration = readFileSync(join(MIGRATIONS, "041_oidc_clients_allow_mcp.sql"), "utf8");
    try {
      // Restore the revision-040 table before seeding the existing client.
      await sql`ALTER TABLE oidc_clients DROP COLUMN allow_mcp`;
      const existing = await sql`
        INSERT INTO oidc_clients (client_id, name, client_secret, redirect_uris, enabled)
        VALUES ('existing', 'Existing app', 'test-secret', ARRAY['https://example.org/callback'], false)
        RETURNING *
      `;

      await sql.unsafe(migration);
      expect(await sql`
        SELECT data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'oidc_clients'
          AND column_name = 'allow_mcp'
      `).toEqual([{ data_type: "boolean", is_nullable: "NO", column_default: "false" }]);
      expect(await sql`SELECT * FROM oidc_clients`).toEqual([{ ...existing[0], allow_mcp: false }]);

      // A future opt-in must survive SQL replay.
      await sql`UPDATE oidc_clients SET allow_mcp = true WHERE client_id = 'existing'`;
      await sql.unsafe(migration);
      expect(await sql`SELECT * FROM oidc_clients`).toEqual([{ ...existing[0], allow_mcp: true }]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("backfills roles for existing agent profiles only", async () => {
    const sql = postgres(await startPostgres(), { max: 1 });
    try {
      const schema = readFileSync(join(MIGRATIONS, "../schema.sql"), "utf8");
      const cut = schema.indexOf("-- Agent profile roles and categories");
      expect(cut).toBeGreaterThan(0);
      await sql.unsafe(schema.slice(0, cut));
      await sql`INSERT INTO agent_profiles (agent_id, name) VALUES ('one', 'One'), ('two', 'Two')`;
      await sql.unsafe(readFileSync(join(MIGRATIONS, "035_agent_profile_roles.sql"), "utf8"));
      await sql`INSERT INTO agent_profiles (agent_id, name) VALUES ('new', 'New')`;
      expect(await sql`
        SELECT p.agent_id, r.system_key, a.principal_kind
        FROM agent_profiles p JOIN role_assignments a ON a.principal_id = p.principal_id
        JOIN roles r ON r.id = a.role_id ORDER BY p.agent_id
      `).toEqual([
        { agent_id: "one", system_key: "admin", principal_kind: "agent_profile" },
        { agent_id: "two", system_key: "admin", principal_kind: "agent_profile" },
      ]);
      expect(await sql`
        SELECT r.system_key, e.level, e.effect FROM role_entries e
        JOIN roles r ON r.id = e.role_id WHERE e.resource_kind = 'agent_profile_root'
      `).toEqual([{ system_key: "default_users", level: "use", effect: "allow" }]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("enforces profile resource and category constraints", async () => {
    const sql = await initializeDatabase();
    try {
      await expect(sql`
        INSERT INTO role_entries (role_id, resource_kind, level)
        SELECT id, 'agent_profile', 'use' FROM roles WHERE system_key = 'admin'
      `).rejects.toMatchObject({ code: "23514", constraint_name: "role_entries_resource_columns_check" });
      await expect(sql`
        UPDATE role_entries SET effect = 'deny', level = NULL WHERE resource_kind = 'agent_profile_root'
      `).rejects.toMatchObject({ code: "23514", constraint_name: "role_entries_deny_folder_check" });

      // Simulate adding a second category kind while keeping the parent FK.
      await sql`ALTER TABLE categories DROP CONSTRAINT categories_kind_check`;
      const [parent] = await sql`
        INSERT INTO categories (kind, name) VALUES ('future_kind', 'Parent') RETURNING id
      `;
      await expect(sql`
        INSERT INTO categories (kind, name, parent_id)
        VALUES ('agent_profile', 'Child', ${parent!.id})
      `).rejects.toMatchObject({ code: "23503", constraint_name: "categories_parent_kind_fkey" });

      await sql`INSERT INTO agent_profiles (agent_id, name) VALUES ('one', 'One')`;
      const insert = () => sql`
        INSERT INTO role_entries (role_id, resource_kind, agent_profile_id, effect)
        SELECT id, 'agent_profile', 'one', 'deny' FROM roles WHERE system_key = 'admin'
      `;
      await insert();
      await expect(insert()).rejects.toMatchObject({ code: "23505", constraint_name: "role_agent_profile" });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("keeps entries on profile rename and removes grants on deletion", async () => {
    const sql = await initializeDatabase();
    try {
      await sql`INSERT INTO agent_profiles (agent_id, name) VALUES ('one', 'One')`;
      await sql`
        INSERT INTO role_assignments (role_id, principal_kind, principal_id)
        SELECT r.id, 'agent_profile', p.principal_id FROM roles r CROSS JOIN agent_profiles p
        WHERE r.system_key = 'admin' AND p.agent_id = 'one'
      `;
      await sql`
        INSERT INTO role_entries (role_id, resource_kind, agent_profile_id, level)
        SELECT id, 'agent_profile', 'one', 'use' FROM roles WHERE system_key = 'admin'
      `;
      await sql`UPDATE agent_profiles SET agent_id = 'renamed' WHERE agent_id = 'one'`;
      expect(await sql`
        SELECT agent_profile_id FROM role_entries WHERE resource_kind = 'agent_profile'
      `).toEqual([{ agent_profile_id: "renamed" }]);
      expect(await sql`SELECT id FROM role_assignments WHERE principal_kind = 'agent_profile'`).toHaveLength(1);

      await sql`DELETE FROM agent_profiles WHERE agent_id = 'renamed'`;
      expect(await sql`SELECT id FROM role_entries WHERE resource_kind = 'agent_profile'`).toEqual([]);
      expect(await sql`SELECT id FROM role_assignments WHERE principal_kind = 'agent_profile'`).toEqual([]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);


  itWithDatabase.each([true, false])("backfills revision 033 agent owners (Admin present: %s)", async (hasAdmin) => {
    const sql = await initializeDatabase();
    try {
      // Restore the revision-033 schema before seeding existing rows.
      await sql`ALTER TABLE agent_profiles DROP COLUMN owner_user_id`;
      await sql`ALTER TABLE sessions DROP COLUMN agent_owner_user_id`;
      await sql`DELETE FROM schema_migrations WHERE ordinal = 34`;
      const [creator] = await sql`
        INSERT INTO users (email, created_at)
        VALUES ('creator@example.org', '2023-01-01') RETURNING id
      `;
      let expectedOwner: string | null = null;
      if (hasAdmin) {
        await sql`
          INSERT INTO users (email, is_admin, created_at)
          VALUES ('later@example.org', true, '2025-01-01')
        `;
        const [firstAdmin] = await sql`
          INSERT INTO users (email, is_admin, created_at)
          VALUES ('earlier@example.org', true, '2024-01-01') RETURNING id
        `;
        expectedOwner = firstAdmin!.id;
      }
      await sql`INSERT INTO agent_profiles (agent_id, name) VALUES ('one', 'One'), ('two', 'Two')`;
      await sql`
        INSERT INTO sessions (session_id, created_by_user_id, metadata) VALUES
          ('persistent', ${creator!.id}, '[{"type":"persistent_session","value":{"enabled":true}}]'),
          ('ordinary', ${creator!.id}, '{}'),
          ('disabled', ${creator!.id}, '[{"type":"persistent_session","value":{"enabled":true}},{"type":"persistent_session","value":{"enabled":false}}]')
      `;

      await sql.unsafe(readFileSync(join(MIGRATIONS, "034_agent_owners.sql"), "utf8"));

      expect(await sql`SELECT agent_id, owner_user_id FROM agent_profiles ORDER BY agent_id`).toEqual([
        { agent_id: "one", owner_user_id: expectedOwner },
        { agent_id: "two", owner_user_id: expectedOwner },
      ]);
      expect(await sql`
        SELECT session_id, created_by_user_id, agent_owner_user_id FROM sessions ORDER BY session_id
      `).toEqual([
        { session_id: "disabled", created_by_user_id: creator!.id, agent_owner_user_id: null },
        { session_id: "ordinary", created_by_user_id: creator!.id, agent_owner_user_id: null },
        { session_id: "persistent", created_by_user_id: creator!.id, agent_owner_user_id: expectedOwner },
      ]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("preserves all Phase I role entry levels on upgrade", async () => {
    const sql = await initializeDatabase();
    try {
      // Restore the revision-031 role entry definition in the test database.
      await sql`ALTER TABLE role_entries DROP COLUMN effect, ALTER COLUMN level SET NOT NULL`;
      await sql`INSERT INTO users (email) VALUES ('phase-one@example.org')`;
      const [role] = await sql`INSERT INTO roles (name) VALUES ('Phase I role') RETURNING id`;
      await sql`
        INSERT INTO folders (id, name, created_by_user_id)
        SELECT level, level, owner.id FROM
          (VALUES ('none'), ('view'), ('use'), ('edit'), ('manage')) AS levels(level)
        CROSS JOIN (SELECT id FROM users WHERE email = 'phase-one@example.org') AS owner
      `;
      await sql`
        INSERT INTO role_entries (role_id, resource_kind, resource_id, level)
        SELECT ${role!.id}, 'folder', id, id FROM folders
        WHERE id IN ('none', 'view', 'use', 'edit', 'manage')
      `;
      await sql`
        INSERT INTO role_entries (role_id, resource_kind, level)
        VALUES (${role!.id}, 'folder_root', 'view')
      `;
      const before = await sql`SELECT * FROM role_entries ORDER BY id`;
      expect(before.length).toBeGreaterThanOrEqual(6);
      await sql.unsafe(readFileSync(join(MIGRATIONS, "032_role_entry_deny.sql"), "utf8"));
      expect(await sql`SELECT * FROM role_entries ORDER BY id`).toEqual(
        before.map((entry) => ({ ...entry, effect: "allow" })),
      );
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("checks the effect, level and resource kind of role entries", async () => {
    const sql = await initializeDatabase();
    try {
      const [role] = await sql`INSERT INTO roles (name) VALUES ('Folder role') RETURNING id`;
      await sql`INSERT INTO users (email) VALUES ('folder-owner@example.org')`;
      await sql`
        INSERT INTO folders (id, name, created_by_user_id)
        SELECT 'protected', 'Protected', id FROM users WHERE email = 'folder-owner@example.org'
      `;
      const insert = (kind: string, folder: string | null, effect: string, level: string | null) => sql`
        INSERT INTO role_entries (role_id, resource_kind, resource_id, effect, level)
        VALUES (${role!.id}, ${kind}, ${folder}, ${effect}, ${level})
      `;
      for (const [effect, level] of [["deny", "view"], ["allow", null]] as const) {
        await expect(insert("folder", "protected", effect, level))
          .rejects.toMatchObject({ code: "23514", constraint_name: "role_entries_effect_level_check" });
      }
      await expect(insert("folder_root", null, "deny", null))
        .rejects.toMatchObject({ code: "23514", constraint_name: "role_entries_deny_folder_check" });
      await expect(insert("folder", "protected", "other", "view"))
        .rejects.toMatchObject({ code: "23514", constraint_name: "role_entries_effect_check" });
      await insert("folder", "protected", "deny", null);
      await expect(insert("folder", "protected", "allow", "view"))
        .rejects.toMatchObject({ code: "23505", constraint_name: "role_folder" });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("adds the audit schema to an installation at migration 030", async () => {
    const sql = postgres(await startPostgres(), { max: 1 });
    try {
      // The baseline migrations expect a pre-existing schema. Reconstruct the
      // revision-030 snapshot by removing the two additive revision-031 changes.
      const schema = readFileSync(join(MIGRATIONS, "../schema.sql"), "utf8");
      const auditSchemaStart = schema.indexOf("-- Audit log schema");
      expect(auditSchemaStart).toBeGreaterThan(0);
      await sql.unsafe(schema.slice(0, auditSchemaStart).replace(
        "  allow_audit_ingest BOOLEAN NOT NULL DEFAULT FALSE,\n", "",
      ));
      await sql`INSERT INTO oidc_clients (client_id, name, client_secret, redirect_uris) VALUES ('hub', 'Hub', 'test', ARRAY['https://example.org/callback'])`;
      await sql.unsafe(readFileSync(join(MIGRATIONS, "031_audit_log.sql"), "utf8"));
      expect(await sql`SELECT client_id, allow_audit_ingest FROM oidc_clients`).toEqual([
        { client_id: "hub", allow_audit_ingest: false },
      ]);
      expect(await sql`SELECT id FROM audit_entries`).toEqual([]);
      const indexes = await sql`SELECT indexname FROM pg_indexes WHERE tablename = 'audit_entries' AND schemaname = 'public'`;
      expect(indexes.map(({ indexname }) => indexname).sort()).toEqual([
        "audit_entries_action_idx", "audit_entries_agent_owner_idx", "audit_entries_item_idx",
        "audit_entries_pkey", "audit_entries_source_idx", "audit_entries_user_idx",
      ]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("refuses mutation on the audit log and expires only whole old months", async () => {
    const sql = await initializeDatabase();
    try {
      const [entry] = await sql`
        INSERT INTO audit_entries (entry_type, action, result, channel)
        VALUES ('read', 'card.read', 'allowed', 'web')
        RETURNING tableoid::regclass::text AS partition
      `;
      for (const relation of ["audit_entries", entry!.partition]) {
        for (const statement of [
          `UPDATE ${relation} SET action = 'edited'`, `DELETE FROM ${relation}`, `TRUNCATE ${relation}`,
        ]) {
          await expect(sql.unsafe(statement)).rejects.toThrow("audit entries are append-only");
        }
      }
      await sql`SELECT ensure_audit_entries_partition(now() - interval '29 days')`;
      await sql`SELECT ensure_audit_entries_partition('2000-01-01T00:00:00Z')`;
      await expect(sql`SELECT expire_audit_entries_partitions(NULL)`)
        .rejects.toMatchObject({ code: "22004" });
      const [oldPartition] = await sql`SELECT to_regclass('audit_entries_2000_01') AS relation`;
      expect(oldPartition?.relation).toBe("audit_entries_2000_01");
      await sql`SELECT expire_audit_entries_partitions(1)`;
      const [partitions] = await sql`
        SELECT to_regclass('audit_entries_2000_01') AS expired,
               to_regclass('audit_entries_' || to_char((now() - interval '29 days') AT TIME ZONE 'UTC', 'YYYY_MM')) AS recent
      `;
      expect(partitions?.expired).toBeNull();
      expect(partitions?.recent).toEqual(expect.any(String));
      expect(await sql`SELECT action, item_id, channel FROM audit_entries ORDER BY id`).toEqual([
        { action: "settings.change", item_id: "session_statistics_projection_v1", channel: "system" },
        { action: "card.read", item_id: null, channel: "web" },
      ]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("creates a missing audit partition and refuses duplicate source entries", async () => {
    const sql = await initializeDatabase();
    try {
      const insert = () => sql`
        INSERT INTO audit_entries (occurred_at, entry_type, action, result, channel, source_client_id, source_entry_id)
        VALUES ('2090-06-01T00:00:00Z', 'change', 'card.update', 'allowed', 'haniel', 'hub', 'entry-1')
      `;
      await expect(insert()).rejects.toMatchObject({ code: "23514" });
      await sql`SELECT ensure_audit_entries_partition('2090-06-01T00:00:00Z')`;
      await insert();
      await expect(insert()).rejects.toMatchObject({ code: "23505" });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("registers confidential OIDC clients on a fresh database", async () => {
    const url = await startPostgres();
    const cwd = environmentDirectory(url);
    const fresh = runWithEnv(MIGRATE, REPOSITORY_ROOT, { HANIEL_SERVICE_CWD: cwd }, "initialize");
    expect(fresh.status, fresh.stderr || fresh.stdout).toBe(0);

    const sql = postgres(url, { max: 1 });
    try {
      await sql`INSERT INTO users (email, slack_id) VALUES ('one@example.org', 'U1'), ('two@example.org', 'U1'), ('three@example.org', NULL)`;
      const [client] = await sql`
        INSERT INTO oidc_clients (client_id, name, client_secret, redirect_uris)
        VALUES ('hub', 'Hub', 'test', ARRAY['https://example.org/callback'])
        RETURNING *
      `;
      expect(client).toEqual({
        id: expect.any(String), client_id: "hub", name: "Hub", client_secret: "test",
        redirect_uris: ["https://example.org/callback"], token_endpoint_auth_method: "client_secret_basic",
        first_party: true, enabled: true, allow_admin_directory: false, allow_audit_ingest: false, allow_mcp: false,
        created_at: expect.any(Date), updated_at: expect.any(Date),
        created_by: null,
      });
      await sql`UPDATE oidc_clients SET token_endpoint_auth_method = 'client_secret_post'`;
      await expect(sql`UPDATE oidc_clients SET token_endpoint_auth_method = 'none'`)
        .rejects.toMatchObject({ code: "23514" });
      await expect(sql`
        INSERT INTO oidc_clients (client_id, name, client_secret, redirect_uris)
        SELECT client_id, name, client_secret, redirect_uris FROM oidc_clients
      `).rejects.toMatchObject({ code: "23505" });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("initializes the statistics checkpoint from the fresh install time", async () => {
    const url = await startPostgres();
    const cwd = environmentDirectory(url);
    const startedAt = Date.now();
    const result = runWithEnv(MIGRATE, REPOSITORY_ROOT, { HANIEL_SERVICE_CWD: cwd }, "initialize");
    const finishedAt = Date.now();
    expect(result.status, result.stderr || result.stdout).toBe(0);

    const sql = postgres(url, { max: 1, idle_timeout: 1 });
    try {
      const [checkpoint] = await sql`
        SELECT value, version, updated_by FROM system_settings
        WHERE setting_key = 'session_statistics_projection_v1'
      `;
      expect(checkpoint?.value).toMatchObject({
        state: "ready", normalization_version: 1, backfill_cutoff_event_id: 0,
        last_session_id: null, last_event_id: null,
      });
      const coveredSince = checkpoint?.value.covered_since;
      expect(typeof coveredSince).toBe("string");
      expect(coveredSince).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const coveredAt = Date.parse(coveredSince);
      expect(Number.isFinite(coveredAt)).toBe(true);
      expect(coveredAt).toBeGreaterThanOrEqual(startedAt - 60_000);
      expect(coveredAt).toBeLessThanOrEqual(finishedAt + 60_000);
      expect(Number(checkpoint?.version)).toBe(2); // schema seed version 1 + 1
      expect(checkpoint?.updated_by).toBe("migration:fresh_install");

      const [cardDispatch] = await sql`
        SELECT value FROM system_settings WHERE setting_key = 'card_dispatch'
      `;
      expect(cardDispatch?.value).toMatchObject({
        reviewMeetsDependency: true, startReleasedDependents: true,
      });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("leaves an existing statistics checkpoint untouched on initialize", async () => {
    const url = await startPostgres();
    const cwd = environmentDirectory(url);
    const serviceEnvironment = { HANIEL_SERVICE_CWD: cwd };
    const fresh = runWithEnv(MIGRATE, REPOSITORY_ROOT, serviceEnvironment, "initialize");
    expect(fresh.status, fresh.stderr || fresh.stdout).toBe(0);

    const sql = postgres(url, { max: 1, idle_timeout: 1 });
    try {
      const [before] = await sql`
        UPDATE system_settings SET
          value = '{"state":"backfilling","normalization_version":1,"covered_since":null,"backfill_cutoff_event_id":null,"last_session_id":null,"last_event_id":null}'::jsonb,
          version = 1, updated_by = 'migration:125_session_statistics_facts'
        WHERE setting_key = 'session_statistics_projection_v1'
        RETURNING value, version, updated_at, updated_by
      `;
      expect(before?.value).toMatchObject({ state: "backfilling", covered_since: null });
      const current = runWithEnv(MIGRATE, REPOSITORY_ROOT, serviceEnvironment, "initialize");
      expect(current.status, current.stderr || current.stdout).toBe(0);
      const [after] = await sql`
        SELECT value, version, updated_at, updated_by FROM system_settings
        WHERE setting_key = 'session_statistics_projection_v1'
      `;
      expect(after).toEqual(before);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);

  itWithDatabase("rebases the pinned v1 ledger with a six-column backup that restores it", async () => {
    const url = await startPostgres();
    const cwd = environmentDirectory(url);
    const serviceEnvironment = { HANIEL_SERVICE_CWD: cwd };

    const fresh = runWithEnv(MIGRATE, REPOSITORY_ROOT, serviceEnvironment, "initialize");
    expect(fresh.status, fresh.stderr || fresh.stdout).toBe(0);
    expectNoSecret(fresh);

    const sql = postgres(url, { max: 1, idle_timeout: 1 });
    try {
      await expectLegacyEventSearchStorageAbsent(sql);
      expect((await sql`SELECT to_regclass('public.event_search_terms') AS relation`)[0]?.relation).toBeNull();
      const prefixIndex = await sql`SELECT pg_get_indexdef('public.event_search_dictionary_korean_prefix'::regclass) AS definition`;
      expect(prefixIndex[0]!.definition).toContain('INCLUDE (term_id)');
      const [eventTypeIndex] = await sql`
        SELECT i.indisvalid, i.indisready, i.indnkeyatts, i.indnatts,
               pg_get_indexdef(i.indexrelid) AS definition
        FROM pg_index i
        WHERE i.indexrelid = 'public.idx_events_event_type_cover'::regclass
      `;
      expect(eventTypeIndex).toMatchObject({ indisvalid: true, indisready: true, indnkeyatts: 1, indnatts: 4 });
      expect(eventTypeIndex!.definition).toContain("INCLUDE (session_id, id, created_at)");

      await sql`ALTER TABLE session_deliveries DROP COLUMN closed_at, DROP COLUMN close_outcome`;
      await sql`DROP TABLE atom_import_handovers, atom_profile_keys, atom_branch_mappings, atom_connection`;
      await seedLegacyV1Ledger(sql);
      const ledgerRows = async () => [...await sql<MigrationLedgerRow[]>`
        SELECT ordinal, migration_id, checksum, release_id, applied_at::text AS applied_at, applied_kind
        FROM schema_migrations ORDER BY ordinal
      `].map((row) => ({ ...row }));
      const before = await ledgerRows();
      expect(before).toHaveLength(185);

      const backupDirectory = join(cwd, "backup");
      mkdirSync(backupDirectory, { recursive: true });
      const receiptPath = join(backupDirectory, "quiescence.json");
      const gatedEnvironment = {
        ...serviceEnvironment,
        HANIEL_BACKUP_DIR: backupDirectory,
        HANIEL_DATABASE_OPERATION: "upgrade",
        HANIEL_DATABASE_REQUIRED_SUBPHASES: "[]",
        HANIEL_DATABASE_AFFECTED_SERVICES: '["soulstream-orch-server"]',
        HANIEL_DEPLOYMENT_JOURNAL: join(backupDirectory, "haniel-deployment.json"),
        HANIEL_DEPLOY_REPO: "soulstream",
        HANIEL_DATABASE_CONTRACT_DIGEST: "b".repeat(64),
        HANIEL_MANIFEST_DIGEST: "a".repeat(64),
        HANIEL_PREVIOUS_HEAD: "1".repeat(40),
        HANIEL_QUIESCENCE_RECEIPT: receiptPath,
        HANIEL_RELEASE_ID: "baseline-rebase-test",
        HANIEL_REQUEST_ID: "migration-runner-test",
        HANIEL_TARGET_HEAD: "2".repeat(40),
      };
      const receipt = {
        request_id: gatedEnvironment.HANIEL_REQUEST_ID,
        repo: gatedEnvironment.HANIEL_DEPLOY_REPO,
        target_head: gatedEnvironment.HANIEL_TARGET_HEAD,
        owner_instance: "owner-1",
        quiescence_nonce: "nonce-1",
        stopped_services: ["soulstream-orch-server"],
        already_stopped_services: [],
        quiesced_services: ["soulstream-orch-server"],
      };
      writeFileSync(receiptPath, JSON.stringify(receipt), "utf8");
      writeFileSync(gatedEnvironment.HANIEL_DEPLOYMENT_JOURNAL, JSON.stringify({
        repo: gatedEnvironment.HANIEL_DEPLOY_REPO,
        request_id: gatedEnvironment.HANIEL_REQUEST_ID,
        target_head: gatedEnvironment.HANIEL_TARGET_HEAD,
        operation: "upgrade",
        expected_operation: "upgrade",
        manifest_digest: gatedEnvironment.HANIEL_MANIFEST_DIGEST,
        database_journal_path: join(backupDirectory, "database-release.json"),
        state: "migrating",
        quiescence_receipt: receipt,
      }), "utf8");
      const phase = (command: string) => {
        const result = runWithEnv(RELEASE_EXECUTOR, REPOSITORY_ROOT, gatedEnvironment, command);
        expect(result.status, result.stderr || result.stdout).toBe(0);
        expectNoSecret(result);
        return JSON.parse(result.stdout.trim().split("\n").at(-1)!) as Record<string, unknown>;
      };
      expect(phase("preflight")).toMatchObject({
        pending_count: migrationManifest.migrations.length,
        pending_additive_only: false,
      });
      expect(phase("apply")).toMatchObject({ status: "applied" });
      await expectEmptyAtomTables(sql);
      const ledger = await sql`SELECT * FROM schema_migrations ORDER BY ordinal`;
      expect(phase("apply")).toMatchObject({ status: "applied" });
      expect(await sql`SELECT * FROM schema_migrations ORDER BY ordinal`).toEqual(ledger);
      await expectEmptyAtomTables(sql);
      await checkAtomConstraints(sql);
      expect(phase("verify")).toMatchObject({ status: "verified" });

      const [baseline, ...later] = migrationManifest.migrations;
      expect([...await sql`
        SELECT ordinal, migration_id, checksum, release_id, applied_kind FROM schema_migrations
        ORDER BY ordinal
      `].map((row) => ({ ...row }))).toEqual([{
        ordinal: 1,
        migration_id: "001_baseline.sql",
        checksum: baseline!.sha256,
        release_id: "baseline-rebase-test",
        applied_kind: "bootstrap",
      }, ...later.map((migration, index) => ({
        ordinal: index + 2,
        migration_id: migration.id,
        checksum: migration.sha256,
        release_id: "baseline-rebase-test",
        applied_kind: "migration",
      }))]);
      expect([...await sql`
        SELECT column_name, data_type, character_maximum_length FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'session_deliveries'
          AND column_name IN ('closed_at', 'close_outcome') ORDER BY column_name
      `]).toEqual([
        { column_name: "close_outcome", data_type: "character varying", character_maximum_length: 24 },
        { column_name: "closed_at", data_type: "timestamp with time zone", character_maximum_length: null },
      ]);

      const backups = readdirSync(backupDirectory)
        .filter((name) => /^schema-migrations-v1-backup-.+\.tsv$/.test(name));
      expect(backups).toHaveLength(1);
      const backup = readFileSync(join(backupDirectory, backups[0]!), "utf8");
      const lines = backup.trimEnd().split("\n");
      expect(lines[0]).toBe("ordinal\tmigration_id\tchecksum\trelease_id\tapplied_at\tapplied_kind");
      expect(lines).toHaveLength(186);

      await sql.begin(async (tx) => {
        await tx`DELETE FROM schema_migrations`;
        const restore = await tx`
          COPY schema_migrations (ordinal, migration_id, checksum, release_id, applied_at, applied_kind)
          FROM STDIN WITH (FORMAT text, HEADER true)
        `.writable();
        await pipeline(Readable.from([backup]), restore);
      });
      expect(await ledgerRows()).toEqual(before);
      expect(computeLedgerDigest(await ledgerRows())).toBe(LEGACY_V1_LEDGER_DIGEST);
      expect((await readMigrationPlan(sql)).rebase).toBe(true);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, DATABASE_TEST_TIMEOUT_MS);
});

function runWithEnv(
  script: string,
  cwd: string,
  extraEnvironment: Record<string, string>,
  ...args: string[]
) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      TMPDIR: process.env.TMPDIR ?? tmpdir(),
      ...extraEnvironment,
    },
    timeout: 60_000,
  });
}

function environmentDirectory(databaseUrl: string) {
  const directory = makeTempDirSync("soul-migration-runner-");
  tempDirs.push(directory);
  writeFileSync(
    join(directory, ".env.soul-server-ts"),
    `DATABASE_URL=${databaseUrl}\nSOULSTREAM_RELEASE_ID=integration-test\n`,
    "utf8",
  );
  return directory;
}

async function initializeDatabase() {
  const url = await startPostgres();
  const cwd = environmentDirectory(url);
  const result = runWithEnv(MIGRATE, REPOSITORY_ROOT, { HANIEL_SERVICE_CWD: cwd }, "initialize");
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return postgres(url, { max: 1 });
}

async function startPostgres() {
  const lease = await provisionTestDatabase({
    prefix: "migration_runner",
    dockerUser: TEST_USER,
    dockerPassword: TEST_PASSWORD,
    dockerDatabase: TEST_DB,
  });
  databaseLeases.push(lease);
  return lease.url;
}

function expectNoSecret(result: { stdout: string; stderr: string }) {
  expect(`${result.stdout}\n${result.stderr}`).not.toContain(TEST_PASSWORD);
}

async function expectLegacyEventSearchStorageAbsent(sql: ReturnType<typeof postgres>) {
  const [state] = await sql`
    SELECT
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'events'
          AND column_name = 'search_vector'
      ) AS has_search_vector,
      to_regclass(current_schema() || '.idx_events_search') IS NOT NULL AS has_legacy_search_index,
      to_regclass(current_schema() || '.idx_events_search_vector') IS NOT NULL AS has_search_vector_index,
      to_regclass(current_schema() || '.idx_events_session_id_id') IS NOT NULL AS has_duplicate_session_index,
      to_regprocedure('update_search_vector()') IS NOT NULL AS has_search_vector_function,
      EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'events'::regclass
          AND tgname = 'trg_events_search_vector'
          AND NOT tgisinternal
      ) AS has_search_vector_trigger
  `;
  expect(state).toEqual({
    has_search_vector: false,
    has_legacy_search_index: false,
    has_search_vector_index: false,
    has_duplicate_session_index: false,
    has_search_vector_function: false,
    has_search_vector_trigger: false,
  });
}
