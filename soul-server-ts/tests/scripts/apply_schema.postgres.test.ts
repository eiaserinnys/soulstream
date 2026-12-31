import { checkAtomConstraints, expectEmptyAtomTables } from "./atom_schema_checks.js";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  hasTestDatabaseResource,
  provisionTestDatabase,
  type TestDatabaseLease,
} from "./database_test_harness.js";

import {
  LEGACY_V1_REFERENCE_SHA,
  migrationSha256,
} from "../../../packages/db-schema/scripts/migration-contract.mjs";
import { seedLegacyV1Ledger } from "../../../packages/db-schema/tests/fixtures/legacy_v1_ledger.mjs";

import { makeTempDirSync } from "../helpers/temp_dir.js";

const SCRIPT_PATH = fileURLToPath(new URL("../../scripts/apply-schema.mjs", import.meta.url));
const RELEASE_EXECUTOR_PATH = fileURLToPath(new URL(
  "../../../packages/db-schema/scripts/release-executor.mjs",
  import.meta.url,
));
const YAML_PATH = fileURLToPath(
  new URL("../../../install/haniel-soul-server-ts.example.yaml", import.meta.url),
);
const WORKER_INSTALL_YAML_PATH = fileURLToPath(
  new URL("../../../install/haniel-worker.yaml.template", import.meta.url),
);
const INSTALLER_PATH = fileURLToPath(new URL("../../../install/install.ps1", import.meta.url));
const WRITER_FIXTURE_PATH = fileURLToPath(
  new URL("../fixtures/example-haniel-services.yaml", import.meta.url),
);

const TEST_DB_NAME = "apply_schema_test_db";
const TEST_USER = "apply_schema_test";
const TEST_PASSWORD = "apply_schema_secret";

const migrationManifest = JSON.parse(readFileSync(
  new URL("../../../packages/db-schema/migration-manifest.json", import.meta.url),
  "utf8",
)) as { migrations: Array<{ id: string; sha256: string }> };
const MANIFEST_MIGRATION_COUNT = migrationManifest.migrations.length;

const tempDirs: string[] = [];
const databaseLeases: TestDatabaseLease[] = [];
const itWithDatabase = hasTestDatabaseResource() ? it : it.skip;
let initialSchemaDatabaseUrl = "";

// Cold container startup is harness setup. Keep it outside the test deadline so
// the assertion measures two schema applications, not registry/image latency.
beforeAll(async () => {
  if (!hasTestDatabaseResource()) return;
  ({ url: initialSchemaDatabaseUrl } = await startPostgres());
});

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const lease of databaseLeases.splice(0)) await lease.cleanup();
});

describe("apply-schema.mjs", () => {
  itWithDatabase("initializes a fresh database and is safe on a current database", async () => {
    const cwd = writeEnv(initialSchemaDatabaseUrl);

    const first = runApplySchema(cwd);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("[apply-schema] schema applied");
    expectNoSecretLeak(first);

    const repeated = runApplySchema(cwd);
    expect(repeated.status).toBe(0);
    expect(repeated.stdout).toContain('"schema_state":"current"');
    expectNoSecretLeak(repeated);

    const notices: Array<{ severity?: string; code?: string }> = [];
    const sql = postgres(initialSchemaDatabaseUrl, {
      max: 1,
      idle_timeout: 1,
      onnotice: (notice) => notices.push(notice),
    });
    try {
      expect(await sql`
        SELECT data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'oidc_clients'
          AND column_name = 'allow_mcp'
      `).toEqual([{ data_type: "boolean", is_nullable: "NO", column_default: "false" }]);
      expect(await sql`
        INSERT INTO oidc_clients (client_id, name, client_secret, redirect_uris)
        VALUES ('hosted-app', 'Hosted app', 'test-secret', ARRAY['https://example.org/callback'])
        RETURNING allow_mcp
      `).toEqual([{ allow_mcp: false }]);
      await expectEmptyAtomTables(sql);
      const rows = await sql<Array<{
        heartbeat_table: string | null;
        transcript_table: string | null;
        event_ingress_receipts_table: string | null;
        transcript_function_count: string | number;
        supervisor_table_count: string | number;
        supervisor_function_count: string | number;
        supervisor_role_column_count: string | number;
        migration_count: string | number;
      }>>`
        SELECT
          to_regclass('public.soulstream_node_heartbeats')::text AS heartbeat_table,
          to_regclass('public.claude_transcript_entries')::text AS transcript_table,
          to_regclass('public.event_ingress_receipts')::text
            AS event_ingress_receipts_table,
          (
            SELECT COUNT(*)::int
            FROM pg_proc
            WHERE proname = 'claude_transcript_append'
          ) AS transcript_function_count,
          (
            SELECT COUNT(*)::int
            FROM pg_class
            WHERE relname IN (
              'supervisor_events',
              'supervisor_source_cursors',
              'supervisor_consumers',
              'supervisor_registry'
            )
              AND relkind IN ('r', 'p')
          ) AS supervisor_table_count,
          (
            SELECT COUNT(*)::int
            FROM pg_proc
            WHERE proname LIKE 'supervisor_%'
          ) AS supervisor_function_count,
          (
            SELECT COUNT(*)::int
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'session_deliveries'
              AND column_name = 'supervisor_role'
          ) AS supervisor_role_column_count,
          (SELECT COUNT(*)::int FROM schema_migrations) AS migration_count
      `;

      expect(rows[0]).toMatchObject({
        heartbeat_table: "soulstream_node_heartbeats",
        transcript_table: null,
        event_ingress_receipts_table: "event_ingress_receipts",
        transcript_function_count: 0,
        supervisor_table_count: 0,
        supervisor_function_count: 0,
        supervisor_role_column_count: 0,
        migration_count: MANIFEST_MIGRATION_COUNT,
      });

      expect(await sql`
        SELECT to_regclass('public.card_links')::text AS link_table,
          EXISTS (SELECT 1 FROM information_schema.columns
            WHERE table_schema='public' AND table_name='cards' AND column_name='outcome') AS card_outcome
      `).toEqual([{ link_table: "card_links", card_outcome: true }]);

      const pageModelTables = await sql<Array<{ table_name: string }>>`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('pages', 'blocks', 'block_operations', 'block_links')
        ORDER BY table_name
      `;
      expect(pageModelTables.map((row) => row.table_name)).toEqual([
        "block_links",
        "block_operations",
        "blocks",
        "pages",
      ]);

      const pageModelColumns = await sql<Array<{
        table_name: string;
        column_name: string;
        is_nullable: string;
        data_type: string;
        is_generated: string;
      }>>`
        SELECT table_name, column_name, is_nullable, data_type, is_generated
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('pages', 'blocks', 'block_operations', 'block_links')
        ORDER BY table_name, ordinal_position
      `;
      expect(columnNames(pageModelColumns, "pages")).toEqual([
        "id", "title", "title_key", "version", "archived", "metadata",
        "created_session_id", "created_event_id", "updated_session_id", "updated_event_id",
        "created_at", "updated_at", "folder_id", "created_by_user_id",
      ]);
      expect(columnNames(pageModelColumns, "blocks")).toEqual([
        "id", "page_id", "parent_id", "position_key", "block_type", "text_plain",
        "properties", "collapsed", "created_session_id", "created_event_id",
        "updated_session_id", "updated_event_id", "created_at", "updated_at",
      ]);
      expect(columnNames(pageModelColumns, "block_operations")).toEqual([
        "id", "page_id", "target_block_id", "operation_type", "actor_kind",
        "actor_session_id", "actor_event_id", "actor_user_id", "idempotency_key",
        "expected_version", "result_version", "payload_json", "reason", "created_at",
      ]);
      expect(columnNames(pageModelColumns, "block_links")).toEqual([
        "id", "source_block_id", "link_kind", "ordinal", "source_start", "source_end",
        "target_page_id", "target_title", "target_title_key", "target_block_id",
        "target_block_ref", "created_at",
      ]);
      expect(pageModelColumns.find(
        (row) => row.table_name === "pages" && row.column_name === "title_key",
      )).toMatchObject({ is_generated: "ALWAYS", is_nullable: "YES" });

      const pageModelConstraints = await sql<Array<{ constraint_name: string }>>`
        SELECT con.conname AS constraint_name
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace ns ON ns.oid = rel.relnamespace
        WHERE ns.nspname = 'public'
          AND rel.relname IN ('pages', 'blocks', 'block_operations', 'block_links')
        ORDER BY con.conname
      `;
      expect(pageModelConstraints.map((row) => row.constraint_name)).toEqual(
        expect.arrayContaining([
          "pages_created_event_fkey",
          "pages_updated_event_fkey",
          "pages_folder_id_fkey",
          "pages_created_by_user_id_fkey",
          "pages_title_check",
          "pages_version_check",
          "blocks_parent_same_page_fkey",
          "blocks_not_own_parent",
          "blocks_created_event_fkey",
          "blocks_updated_event_fkey",
          "block_operations_actor_event_fkey",
          "block_operations_user_actor_check",
          "block_operations_version_check",
          "block_links_target_shape_check",
          "uq_blocks_page_id_id",
          "uq_block_links_source_ordinal",
        ]),
      );
      expect(pageModelConstraints.map((row) => row.constraint_name)).not.toContain(
        "block_operations_agent_actor_check",
      );

      const pageModelIndexes = await sql<Array<{ indexname: string }>>`
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('pages', 'blocks', 'block_operations', 'block_links')
        ORDER BY indexname
      `;
      expect(pageModelIndexes.map((row) => row.indexname)).toEqual(
        expect.arrayContaining([
          "uq_pages_title_key",
          "idx_pages_active_updated",
          "idx_blocks_tree",
          "idx_blocks_type",
          "uq_block_operations_idempotency",
          "idx_block_operations_page",
          "idx_block_operations_target",
          "idx_block_links_target_page",
          "idx_block_links_unresolved_page",
          "idx_block_links_target_block",
        ]),
      );

      await sql`
        INSERT INTO pages (id, title)
        VALUES ('page-schema-1', '  Daily Note  ')
      `;
      await expect(sql`
        INSERT INTO pages (id, title)
        VALUES ('page-schema-2', 'daily note')
      `).rejects.toMatchObject({ code: "23505" });
      await sql`
        INSERT INTO blocks (id, page_id, position_key)
        VALUES ('block-schema-1', 'page-schema-1', 'V')
      `;
      await sql`
        INSERT INTO block_operations (
          id, page_id, operation_type, actor_kind, idempotency_key,
          expected_version, result_version
        ) VALUES (
          'operation-system', 'page-schema-1', 'create_block', 'system',
          'schema:system:1', 1, 2
        )
      `;
      await sql`
        WITH owner AS (INSERT INTO users (email) VALUES ('schema@example.test') RETURNING id)
        INSERT INTO sessions (session_id, session_type, status, created_by_user_id)
        SELECT 'schema-agent-session', 'codex', 'completed', id FROM owner
      `;
      await sql`
        INSERT INTO events (session_id, id, event_type)
        VALUES ('schema-agent-session', 1, 'assistant_message')
      `;
      await sql`
        INSERT INTO block_operations (
          id, page_id, operation_type, actor_kind, actor_session_id,
          actor_event_id, idempotency_key,
          expected_version, result_version
        ) VALUES (
          'operation-agent-delete-session', 'page-schema-1', 'create_block', 'agent',
          'schema-agent-session', 1, 'schema:agent:1', 2, 3
        )
      `;
      await sql`SELECT session_delete('schema-agent-session')`;
      const [preservedAgentOperation] = await sql<Array<{
        actor_kind: string;
        actor_session_id: string | null;
        actor_event_id: number | null;
      }>>`
        SELECT actor_kind, actor_session_id, actor_event_id
        FROM block_operations
        WHERE id = 'operation-agent-delete-session'
      `;
      expect(preservedAgentOperation).toMatchObject({
        actor_kind: "agent",
        actor_session_id: null,
      });
      expect([null, 1]).toContain(preservedAgentOperation?.actor_event_id);
      await expect(sql`
        INSERT INTO block_operations (
          id, page_id, operation_type, actor_kind, idempotency_key,
          expected_version, result_version
        ) VALUES (
          'operation-user-missing-id', 'page-schema-1', 'create_block', 'user',
          'schema:user:1', 2, 3
        )
      `).rejects.toMatchObject({ code: "23514" });
      await expect(sql`
        INSERT INTO block_links (
          id, source_block_id, link_kind, ordinal, source_start, source_end
        ) VALUES (
          'link-invalid-shape', 'block-schema-1', 'inline_page', 0, 0, 8
        )
      `).rejects.toMatchObject({ code: "23514" });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, 90_000);

  itWithDatabase(
    "refuses a ledger short of the pinned v1 ledger and leaves it untouched",
    async () => {
      const { url } = await startPostgres();
      const cwd = writeEnv(url);
      const initialized = runApplySchema(cwd);
      expect(initialized.status, initialized.stderr || initialized.stdout).toBe(0);

      const sql = postgres(url, { max: 1, idle_timeout: 1 });
      try {
        await seedLegacyV1Ledger(sql);
        await sql`DELETE FROM schema_migrations WHERE ordinal = 185`;

        const refused = runApplySchema(cwd);
        expect(refused.status).not.toBe(0);
        expect(`${refused.stdout}\n${refused.stderr}`).toContain(LEGACY_V1_REFERENCE_SHA);
        expectNoSecretLeak(refused);
        expect(await readLedgerIds(sql)).toHaveLength(184);
      } finally {
        await sql.end({ timeout: 5 });
      }
    },
    90_000,
  );

  itWithDatabase(
    "carries a pinned v1 ledger through the baseline and a later migration once",
    async () => {
      const { url } = await startPostgres();
      const cwd = writeEnv(url);
      const initialized = runApplySchema(cwd);
      expect(initialized.status, initialized.stderr || initialized.stdout).toBe(0);

      const sql = postgres(url, { max: 2, idle_timeout: 1 });
      try {
        await seedLegacyV1Ledger(sql);
        await sql`DROP TABLE atom_import_handovers, atom_profile_keys, atom_branch_mappings, atom_connection`;
        const executor = releaseExecutorWithNextMigration("ALTER TABLE users ADD COLUMN next_marker TEXT;\n");
        const gatedEnvironment = prepareDatabaseRelease(cwd, executor);

        const first = await runMigrationAsync(cwd, "apply", gatedEnvironment, executor);
        expect(first.status, first.stderr || first.stdout).toBe(0);
        expectNoSecretLeak(first);
        expect([...await sql`
          SELECT migration_id, ordinal, applied_kind FROM schema_migrations ORDER BY ordinal
        `].map((row) => ({ ...row }))).toEqual([
          { migration_id: "001_baseline.sql", ordinal: 1, applied_kind: "bootstrap" },
          ...migrationManifest.migrations.slice(1).map(({ id }, index) => (
            { migration_id: id, ordinal: index + 2, applied_kind: "migration" }
          )),
          { migration_id: NEXT_MIGRATION_ID, ordinal: MANIFEST_MIGRATION_COUNT + 1, applied_kind: "migration" },
        ]);

        await expectEmptyAtomTables(sql);
        const ledger = await sql`SELECT * FROM schema_migrations ORDER BY ordinal`;
        const repeated = runMigration(cwd, "apply", gatedEnvironment, executor);
        expect(repeated.status).toBe(0);
        expect(repeated.stdout).toContain('"status":"applied"');
        expectNoSecretLeak(repeated);
        expect(await sql`SELECT * FROM schema_migrations ORDER BY ordinal`).toEqual(ledger);
        await expectEmptyAtomTables(sql);
        await checkAtomConstraints(sql);

        const verified = runMigration(cwd, "verify", gatedEnvironment, executor);
        expect(verified.status).toBe(0);
        expect(verified.stdout).toContain('"status":"verified"');
        expectNoSecretLeak(verified);
      } finally {
        await sql.end({ timeout: 5 });
      }
    },
    90_000,
  );

  itWithDatabase(
    "aborts the release migration transaction and blocks startup verification on DDL failure",
    async () => {
      const { url } = await startPostgres();
      const cwd = writeEnv(url);
      const initialized = runApplySchema(cwd);
      expect(initialized.status, initialized.stderr || initialized.stdout).toBe(0);

      const sql = postgres(url, { max: 1, idle_timeout: 1 });
      try {
        await seedLegacyV1Ledger(sql);
        const before = await readLedgerIds(sql);
        const executor = releaseExecutorWithNextMigration("DROP TABLE missing_next_table;\n");
        const gatedEnvironment = prepareDatabaseRelease(cwd, executor);

        const failed = runMigration(cwd, "apply", gatedEnvironment, executor);
        expect(failed.status).not.toBe(0);
        expect(failed.stderr).toContain('"ok":false');
        expectNoSecretLeak(failed);

        expect(before).toHaveLength(185);
        expect(await readLedgerIds(sql)).toEqual(before);

        const startupVerify = runMigration(cwd, "verify", gatedEnvironment, executor);
        expect(startupVerify.status).not.toBe(0);
        expect(startupVerify.stderr).toContain("POST_VERIFY_FAILED");
        expect(startupVerify.stderr).toContain("applied database release phase is required");
        expectNoSecretLeak(startupVerify);
      } finally {
        await sql.end({ timeout: 5 });
      }
    },
    90_000,
  );

  it("exits non-zero without leaking the DATABASE_URL when schema apply fails", () => {
    const cwd = writeEnv(
      `postgresql://${TEST_USER}:${TEST_PASSWORD}@127.0.0.1:1/${TEST_DB_NAME}`,
    );

    const result = runApplySchema(cwd);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("[apply-schema] failed");
    expect(result.stderr).toMatch(/Error:|PostgresError:|AggregateError:/);
    expect(result.stderr).toContain("at ");
    expectNoSecretLeak(result);
  });

  it("keeps worker Haniel config free of database startup gates", () => {
    const yaml = readFileSync(YAML_PATH, "utf8");
    const parsed = parseYaml(yaml) as HanielSoulServerTsExample;
    const service = parsed.services["soulstream-server"];
    const envConfig = parsed.install.configs["soul-server-ts-env"];

    expect(parsed.repos["soulstream-server-src"].release_manifest).toBe(
      "deploy/release-manifest-worker.json",
    );
    expect(service.release_env_file).toBe(
      "./services/soulstream/.env.soul-server-ts",
    );
    expect(service.hooks).not.toHaveProperty("pre_start");
    expect(service.hooks.post_pull).not.toContain("apply-schema.mjs");
    expect(service.hooks.post_pull).toContain(
      'build_with_release_env.mjs --env-file "{root}/services/soulstream/.env.soul-server-ts"',
    );
    expect(envConfig.keys.map((entry) => entry.key)).not.toContain("DATABASE_URL");
    expect(envConfig.keys.map((entry) => entry.key)).toContain("EVENT_OUTBOX_DIR");
  });

  it("configures the installer as a remote worker without a database writer", () => {
    const yaml = readFileSync(WORKER_INSTALL_YAML_PATH, "utf8");
    const parsed = parseYaml(yaml) as HanielWorkerTemplate;
    const service = parsed.services["soul-server-ts"];
    const installer = readFileSync(INSTALLER_PATH, "utf8");

    expect(parsed.repos.soulstream.release_manifest).toBe(
      "deploy/release-manifest-worker.json",
    );
    expect(service.ready).toBe("http://127.0.0.1:__PORT__/health");
    expect(service.hooks).not.toHaveProperty("pre_start");
    const workerEnv = parsed.install.configs["soul-server-ts-env"];
    expect(workerEnv.keys.map((entry) => entry.key)).not.toContain("DATABASE_URL");
    expect(workerEnv.keys.map((entry) => entry.key)).toContain("SOULSTREAM_UPSTREAM_URL");
    expect(workerEnv.keys.map((entry) => entry.key)).toContain("EVENT_OUTBOX_DIR");
    expect(yaml).toContain("default: __UPSTREAM_URL__");
    expect(installer).toContain("-UpstreamUrl");
    expect(installer).not.toContain("DatabaseUrl");
    expect(installer).not.toContain('node "packages/db-schema/scripts/migrate.mjs" initialize');
    expect(installer).not.toContain("SkipDashboard");
    expect(installer).toContain("-AuthBearerToken is required in non-interactive mode");
  });

  it("pins release migration execution to the orch authority", () => {
    const fixture = parseYaml(readFileSync(WRITER_FIXTURE_PATH, "utf8")) as {
      services: Record<string, { repo?: string; after?: string[] }>;
    };
    const manifest = JSON.parse(readFileSync(
      fileURLToPath(new URL("../../../deploy/release-manifest.json", import.meta.url)),
      "utf8",
    ));

    const soulstreamServices = Object.entries(fixture.services)
      .filter(([, service]) => service.repo === "soulstream")
      .map(([name]) => name)
      .sort();
    expect(soulstreamServices).toEqual([
      "soulstream-orch-server",
      "soulstream-soul-server-ts",
    ]);
    expect(manifest.environment_service).toBe("soulstream-orch-server");
    expect(manifest.migration.apply.command).toBe(
      "node packages/db-schema/scripts/release-executor.mjs apply --manifest deploy/release-manifest.json --database-contract deploy/database-release-central.json",
    );
    expect(fixture.services["soulstream-soul-server-ts"]!.after).toEqual([
      "soulstream-orch-server",
    ]);
  });
});

interface HanielSoulServerTsExample {
  repos: {
    "soulstream-server-src": {
      release_manifest: string;
    };
  };
  services: {
    "soulstream-server": {
      release_env_file: string;
      hooks: {
        post_pull: string;
        pre_start?: string;
      };
    };
  };
  install: {
    configs: {
      "soul-server-ts-env": {
        keys: Array<{ key: string }>;
      };
    };
  };
}

interface HanielWorkerTemplate {
  repos: { soulstream: { release_manifest: string } };
  install: {
    configs: {
      "soul-server-ts-env": { keys: Array<{ key: string }> };
    };
  };
  services: {
    "soul-server-ts": {
      ready: string;
      hooks: { post_pull: string; pre_start?: string };
    };
  };
}

function runApplySchema(cwd: string) {
  return spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd,
    encoding: "utf8",
    env: minimalEnv(),
    timeout: 15_000,
  });
}

function runMigration(
  cwd: string,
  mode: "apply" | "verify",
  extraEnvironment: Record<string, string> = {},
  executor = RELEASE_EXECUTOR_PATH,
) {
  return spawnSync(process.execPath, [executor, mode], {
    cwd,
    encoding: "utf8",
    env: minimalEnv(extraEnvironment),
    timeout: 30_000,
  });
}

async function runMigrationAsync(
  cwd: string,
  mode: "apply" | "verify",
  extraEnvironment: Record<string, string> = {},
  executor = RELEASE_EXECUTOR_PATH,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [executor, mode], {
      cwd,
      env: minimalEnv(extraEnvironment),
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`migration ${mode} timed out`));
    }, 30_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timeout);
      resolve({ status, stdout, stderr });
    });
  });
}

const NEXT_MIGRATION_ID = "999_test_next.sql";

function releaseExecutorWithNextMigration(nextSql: string): string {
  const source = fileURLToPath(new URL("../../../packages/db-schema", import.meta.url));
  const directory = makeTempDirSync("soul-next-migration-");
  tempDirs.push(directory);
  const root = realpathSync(directory);
  cpSync(source, root, {
    recursive: true,
    filter: (path) => !["node_modules", "tests"].includes(basename(path)),
  });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "junction");
  writeFileSync(join(root, "sql", "migrations", NEXT_MIGRATION_ID), nextSql, "utf8");
  writeFileSync(join(root, "migration-manifest.json"), JSON.stringify({
    schema_version: "soulstream.migrations.v1",
    migrations: [
      ...migrationManifest.migrations,
      { id: NEXT_MIGRATION_ID, sha256: migrationSha256(nextSql) },
    ],
  }), "utf8");
  return join(root, "scripts", "release-executor.mjs");
}

async function readLedgerIds(sql: ReturnType<typeof postgres>): Promise<string[]> {
  const rows = await sql<Array<{ migration_id: string }>>`
    SELECT migration_id FROM schema_migrations ORDER BY ordinal
  `;
  return rows.map((row) => row.migration_id);
}

function minimalEnv(extraEnvironment: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    ...extraEnvironment,
  };
}

function prepareDatabaseRelease(
  cwd: string,
  executor = RELEASE_EXECUTOR_PATH,
): Record<string, string> {
  const backupDirectory = join(cwd, "backup");
  const receiptPath = join(backupDirectory, "quiescence.json");
  mkdirSync(backupDirectory, { recursive: true });
  const environment = {
    HANIEL_BACKUP_DIR: backupDirectory,
    HANIEL_DATABASE_OPERATION: "upgrade",
    HANIEL_DEPLOYMENT_JOURNAL: join(backupDirectory, "haniel-deployment.json"),
    HANIEL_DEPLOY_REPO: "soulstream",
    HANIEL_DATABASE_CONTRACT_DIGEST: "b".repeat(64),
    HANIEL_DATABASE_REQUIRED_SUBPHASES: "[]",
    HANIEL_DATABASE_AFFECTED_SERVICES: '["soulstream-orch-server"]',
    HANIEL_MANIFEST_DIGEST: "a".repeat(64),
    HANIEL_PREVIOUS_HEAD: "1".repeat(40),
    HANIEL_QUIESCENCE_RECEIPT: receiptPath,
    HANIEL_RELEASE_ID: "fresh-install-test",
    HANIEL_REQUEST_ID: "runtime-migration-test",
    HANIEL_TARGET_HEAD: "2".repeat(40),
  };
  writeFileSync(receiptPath, JSON.stringify({
    request_id: environment.HANIEL_REQUEST_ID,
    repo: environment.HANIEL_DEPLOY_REPO,
    target_head: environment.HANIEL_TARGET_HEAD,
    owner_instance: "owner-1",
    quiescence_nonce: "nonce-1",
    stopped_services: ["soulstream-orch-server"],
    already_stopped_services: [],
    quiesced_services: ["soulstream-orch-server"],
  }), "utf8");
  writeFileSync(environment.HANIEL_DEPLOYMENT_JOURNAL, JSON.stringify({
    repo: environment.HANIEL_DEPLOY_REPO,
    request_id: environment.HANIEL_REQUEST_ID,
    target_head: environment.HANIEL_TARGET_HEAD,
    operation: "upgrade",
    expected_operation: "upgrade",
    manifest_digest: environment.HANIEL_MANIFEST_DIGEST,
    database_journal_path: join(backupDirectory, "database-release.json"),
    state: "migrating",
    quiescence_receipt: JSON.parse(readFileSync(receiptPath, "utf8")),
  }), "utf8");
  const preflight = spawnSync(process.execPath, [executor, "preflight"], {
    cwd,
    encoding: "utf8",
    env: minimalEnv(environment),
    timeout: 30_000,
  });
  expect(preflight.status).toBe(0);
  expectNoSecretLeak(preflight);
  return environment;
}

function writeEnv(databaseUrl: string): string {
  const dir = makeTempDirSync("soul-apply-schema-");
  tempDirs.push(dir);
  writeFileSync(
    join(dir, ".env.soul-server-ts"),
    `DATABASE_URL=${databaseUrl}\nSOULSTREAM_RELEASE_ID=fresh-install-test\n`,
    "utf8",
  );
  return dir;
}

async function startPostgres(): Promise<{ url: string }> {
  const lease = await provisionTestDatabase({
    prefix: "apply_schema",
    dockerUser: TEST_USER,
    dockerPassword: TEST_PASSWORD,
    dockerDatabase: TEST_DB_NAME,
  });
  databaseLeases.push(lease);
  return { url: lease.url };
}

function expectNoSecretLeak(result: { stdout: string; stderr: string }) {
  const output = `${result.stdout}\n${result.stderr}`;
  expect(output).not.toContain(TEST_PASSWORD);
  expect(output).not.toContain(`${TEST_USER}:${TEST_PASSWORD}`);
  expect(output).not.toContain("DATABASE_URL=");
}

function columnNames(
  rows: Array<{ table_name: string; column_name: string }>,
  tableName: string,
): string[] {
  return rows
    .filter((row) => row.table_name === tableName)
    .map((row) => row.column_name);
}
