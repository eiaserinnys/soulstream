import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { CARD_COLOR_KEYS } from "@soulstream/wire-schema/card-colors";

import {
  LEGACY_BETA_V1_LEDGER_COUNT,
  LEGACY_BETA_V1_LEDGER_DIGEST,
  LEGACY_V1_LEDGER_COUNT,
  LEGACY_V1_LEDGER_DIGEST,
  LEGACY_V1_REFERENCE_SHA,
  buildMigrationPlan,
  classifySchemaState,
  computeLedgerDigest,
  deploymentEnvironmentPath,
  loadMigrationManifest,
  migrationSha256,
  validateLedger,
  readDatabaseUrl,
  releaseServiceEnvironmentPath,
} from "../../../packages/db-schema/scripts/migration-contract.mjs";
import { classifyMigrationSql } from "../../../packages/db-schema/scripts/migration-additive.mjs";
import { legacyV1Ledger } from "../../../packages/db-schema/tests/fixtures/legacy_v1_ledger.mjs";
import {
  formatMigrationError,
} from "../../../packages/db-schema/scripts/migrate.mjs";

const empty = { sessions: null, folders: null, cards: null };

const current = {
  sessions: "r",
  folders: "r",
  folderOperations: "r",
  cards: "r",
  cardReports: "r",
  cardQuestions: "r",
  cardsHaveFolderRequest: true,
  sessionsHaveCard: true,
};

const schema = readFileSync(fileURLToPath(
  new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url),
), "utf8");

const ledgerOf = (migrations: Array<{ id: string; sha256: string; ordinal: number }>) =>
  migrations.map((item) => ({ migration_id: item.id, checksum: item.sha256, ordinal: item.ordinal }));

describe("versioned migration contract", () => {
  it("keeps event searchable text non-null and append functions null-safe", () => {
    expect(schema).toMatch(/searchable_text\s+TEXT NOT NULL DEFAULT ''/);
    expect(schema).toContain("p_event_payload::jsonb, COALESCE(p_searchable_text, ''), p_now");
    expect(schema).toContain("v_payload, COALESCE(p_searchable_text, ''),");
  });

  it("uses the same migration checksum after a Windows CRLF checkout", () => {
    const lf = "SELECT 1;\nSELECT 2;\n";
    const crlf = lf.replaceAll("\n", "\r\n");

    expect(migrationSha256(crlf)).toBe(migrationSha256(lf));
  });

  it("keeps the central manifest free of removed migration policy fields", () => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/release-manifest.json", import.meta.url),
    ), "utf8"));

    expect(manifest.environment_service).toBe("soulstream-orch-server");
    expect(manifest.migration.apply.command).toBe(
      "node packages/db-schema/scripts/release-executor.mjs apply --manifest deploy/release-manifest.json --database-contract deploy/database-release-central.json",
    );
    const centralContract = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/database-release-central.json", import.meta.url),
    ), "utf8"));
    expect(centralContract.required_subphases).toEqual([]);
    expect(manifest.migration).not.toHaveProperty("destructive");
    expect(manifest.migration).not.toHaveProperty("backup");
    expect(manifest.migration).not.toHaveProperty("verify_backup");
    expect(manifest.migration).toMatchObject({
      operation: "discover",
      result_contract: "soulstream.database-release.v1",
      provenance_probe: {
        prepare: expect.objectContaining({
          name: "prepare-database-release-probe",
          command: expect.stringContaining("--ignore-scripts"),
        }),
        probe: expect.objectContaining({
          command: expect.stringContaining("release-executor.mjs probe"),
        }),
      },
    });
    expect(manifest.recovery.command).toMatchObject({
      name: "recover-database-release",
      command: expect.stringContaining("release-executor.mjs recover"),
    });
  });

  it("keeps worker deployments database-free and standalone migration-authoritative", () => {
    const worker = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/release-manifest-worker.json", import.meta.url),
    ), "utf8"));
    const standalone = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/release-manifest-standalone.json", import.meta.url),
    ), "utf8"));
    const cluster = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/release-manifest.json", import.meta.url),
    ), "utf8"));
    const standaloneContract = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/database-release-standalone.json", import.meta.url),
    ), "utf8"));
    const centralContract = JSON.parse(readFileSync(fileURLToPath(
      new URL("../../../deploy/database-release-central.json", import.meta.url),
    ), "utf8"));

    expect(worker).toMatchObject({
      release_id: "soulstream-worker-env-bound-v2",
      environment_service: "soulstream-server",
      requires_service_env_file: true,
    });
    expect(worker).not.toHaveProperty("migration");
    expect(worker.post_start_verify).toEqual([{
      name: "verify-release-health",
      command: "node soul-server-ts/scripts/verify-release-health.mjs --scope cluster",
      timeout_seconds: 300,
    }]);
    expect(JSON.stringify(worker)).not.toMatch(/migrate|backup|DATABASE_URL/);

    expect(standalone.environment_service).toBe("soul-server-ts");
    expect(standalone.migration).toMatchObject({
      operation: "discover",
      result_contract: "soulstream.database-release.v1",
      preflight: {
        command: expect.stringContaining("--manifest deploy/release-manifest-standalone.json"),
      },
      apply: {
        name: "apply-migrations",
        command: "node packages/db-schema/scripts/release-executor.mjs apply "
          + "--manifest deploy/release-manifest-standalone.json "
          + "--database-contract deploy/database-release-standalone.json",
        timeout_seconds: 300,
      },
    });
    expect(standalone.migration).not.toHaveProperty("destructive");
    expect(standalone.migration).not.toHaveProperty("backup");
    expect(standalone.migration).not.toHaveProperty("verify_backup");
    expect(standaloneContract).toEqual({
      schema_version: "soulstream.database-release-manifest.v2",
      affected_services: ["soul-server-ts"],
      required_subphases: [],
    });
    expect(centralContract).toEqual({
      schema_version: "soulstream.database-release-manifest.v2",
      affected_services: ["soulstream-orch-server", "soulstream-soul-server-ts"],
      required_subphases: [],
    });
    expect(standalone.post_start_verify).toEqual(
      cluster.post_start_verify.map((command: { name: string }) => (
        command.name === "verify-release-health"
          ? { ...command, command: "node soul-server-ts/scripts/verify-release-health.mjs --scope standalone" }
          : command.name === "verify-migration-ledger"
            ? {
              ...command,
              command: "node packages/db-schema/scripts/release-executor.mjs verify "
                + "--manifest deploy/release-manifest-standalone.json "
                + "--database-contract deploy/database-release-standalone.json",
            }
          : command
      )),
    );
    expect(cluster.post_start_verify.map((command: { name: string }) => command.name))
      .toEqual(["verify-migration-ledger", "verify-release-health"]);
  });
  it("loads release settings from the declared Haniel service cwd", () => {
    expect(deploymentEnvironmentPath(
      { HANIEL_SERVICE_CWD: "/service-root" },
      "/repo-root",
    )).toBe(resolve("/service-root/.env.soul-server-ts"));
    expect(deploymentEnvironmentPath({}, "/repo-root")).toBe(
      resolve("/repo-root/.env.soul-server-ts"),
    );
  });

  it("prefers the migration credential so runtime roles need no DDL grant", () => {
    const runtime = "postgres://runtime@127.0.0.1:5432/soulstream";
    const migration = "postgres://admin@127.0.0.1:5432/soulstream?options=-c%20role%3Downer";

    expect(readDatabaseUrl({ DATABASE_URL: runtime })).toBe(runtime);
    expect(readDatabaseUrl({
      DATABASE_URL: runtime,
      MIGRATION_DATABASE_URL: migration,
    })).toBe(migration);
    // 비어 있거나 공백뿐이면 주지 않은 것으로 본다 — 기존 trim 규칙 그대로다.
    expect(readDatabaseUrl({ DATABASE_URL: runtime, MIGRATION_DATABASE_URL: "" })).toBe(runtime);
    expect(readDatabaseUrl({ DATABASE_URL: runtime, MIGRATION_DATABASE_URL: "   " }))
      .toBe(runtime);
    expect(() => readDatabaseUrl({})).toThrow("DATABASE_URL is required");
    expect(() => readDatabaseUrl({ MIGRATION_DATABASE_URL: "not-a-url" }))
      .toThrow("must be postgres:// or postgresql://");
  });

  it("hides both connection strings from a failed migration report", () => {
    // 마이그레이션 자격증명은 런타임보다 권한이 높을 수 있다. 실패 로그에
    // 평문으로 남으면 그 한 번으로 새어 나간다.
    const runtime = "postgres://runtime:pw@127.0.0.1:5432/soulstream";
    const migration = "postgres://admin:secret@127.0.0.1:5432/soulstream?options=-c%20role%3Downer";
    const env = { DATABASE_URL: runtime, MIGRATION_DATABASE_URL: migration };

    const text = formatMigrationError(
      new Error(`connect failed for ${migration} falling back to ${runtime}`),
      env,
    );

    expect(text).not.toContain("secret");
    expect(text).not.toContain(migration);
    expect(text).not.toContain(runtime);
    expect(text).toContain("[redacted MIGRATION_DATABASE_URL]");
    expect(text).toContain("[redacted DATABASE_URL]");
  });

  it("reads the release env snapshot Haniel hands over for migration tooling", () => {
    const snapshot = "/tmp/haniel-release-env-x/service.env";

    expect(releaseServiceEnvironmentPath({ HANIEL_SERVICE_ENV_FILE: snapshot }, "/repo-root"))
      .toBe(resolve(snapshot));

    // 서비스 cwd 가 함께 와도 스냅샷이 이긴다.
    expect(releaseServiceEnvironmentPath(
      { HANIEL_SERVICE_CWD: "/service-root", HANIEL_SERVICE_ENV_FILE: snapshot },
      "/repo-root",
    )).toBe(resolve(snapshot));

    // 넘어오지 않거나 공백뿐이면 워커 경로로 돌아간다.
    expect(releaseServiceEnvironmentPath({ HANIEL_SERVICE_ENV_FILE: "   " }, "/repo-root"))
      .toBe(resolve("/repo-root/.env.soul-server-ts"));
    expect(releaseServiceEnvironmentPath({ HANIEL_SERVICE_CWD: "/service-root" }, "/repo-root"))
      .toBe(resolve("/service-root/.env.soul-server-ts"));
  });

  it("keeps the worker env path blind to whichever service is being released", () => {
    // 회귀 가드. 이 함수가 스냅샷을 보게 되면 release health 가 orch 를 배포하는
    // 동안 orch 의 env 를 워커 것인 양 읽어 MCP_ENABLED 를 잃고
    // HOST/PORT/AUTH_BEARER_TOKEN 까지 orch 값으로 덮인다.
    expect(deploymentEnvironmentPath(
      {
        HANIEL_SERVICE_CWD: "/service-root",
        HANIEL_SERVICE_ENV_FILE: "/tmp/haniel-release-env-x/service.env",
      },
      "/repo-root",
    )).toBe(resolve("/service-root/.env.soul-server-ts"));

    expect(deploymentEnvironmentPath(
      { HANIEL_SERVICE_ENV_FILE: "/tmp/haniel-release-env-x/service.env" },
      "/repo-root",
    )).toBe(resolve("/repo-root/.env.soul-server-ts"));
  });

  it("loads the full-filename manifest in deterministic order with verified checksums", async () => {
    const migrations = await loadMigrationManifest();

    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations[0]!.id).toBe("001_baseline.sql");
    expect(migrations.at(-1)?.ordinal).toBe(migrations.length);
    expect(migrations.map((item) => item.id)).toEqual(
      [...migrations.map((item) => item.id)].sort(),
    );
    expect(migrations.every((item) => !Object.hasOwn(item, "destructive"))).toBe(true);
    expect(migrations.every((item) => !Object.hasOwn(item, "rollback_compatibility"))).toBe(true);
  });

  it("records the pinned v1 commit in a comment-only baseline that stays non-additive", async () => {
    const [baseline] = await loadMigrationManifest();

    expect(baseline!.sql).toMatch(/^--[^\n]*\n$/);
    expect(baseline!.sql).toContain(LEGACY_V1_REFERENCE_SHA);
    expect(baseline!.sql).toContain("bb9fd845015d95e4e4af4527bb1fc4cdaa485263a65cb87d5bd712360ee68beb");
    expect(migrationSha256(baseline!.sql)).toBe(baseline!.sha256);
    expect(classifyMigrationSql(baseline!.sql).additive).toBe(false);
  });

  it("keeps the card execution, attachment and schedule contracts in the schema", () => {
    expect(schema).toContain("CREATE TABLE IF NOT EXISTS card_execution_requests");
    expect(schema).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_card_execution_pending ON card_execution_requests(card_id) WHERE state='pending'");
    expect(schema).toMatch(/attachments\s+JSONB NOT NULL DEFAULT '\[\]'::jsonb/);
    expect(schema).not.toMatch(/\bchecklist_enabled\b/);
    expect(schema).toContain("schedule_kind               TEXT NOT NULL DEFAULT 'recurring'");
    expect(schema).toContain("run_at                       TIMESTAMPTZ");
    expect(schema).toContain("CONSTRAINT recurring_jobs_schedule_shape CHECK (");
    expect(schema).toContain("schedule_kind = 'once' AND jsonb_array_length(schedule_expressions) = 0 AND run_at IS NOT NULL");
    expect(schema).toContain("job_id                      TEXT NOT NULL REFERENCES recurring_jobs(job_id)");
  });

  it("keeps the card check-item contract in the canonical schema", () => {
    expect(schema).toMatch(/items\s+JSONB NOT NULL DEFAULT '\[\]'::jsonb/);
    expect(schema).toMatch(/now\s+JSONB/);
    expect(schema).toMatch(/ALTER TABLE cards\s+ADD COLUMN IF NOT EXISTS items JSONB NOT NULL DEFAULT '\[\]'::jsonb/);
    expect(schema).toMatch(/ALTER TABLE card_comments\s+ADD COLUMN IF NOT EXISTS item_id INTEGER/);
    expect(schema).toMatch(/CHECK \(kind IN \('comment',\s*'spoken',\s*'note'\)\)/);
  });

  it("keeps terminal status and execution registration on the sessions-row canon", () => {
    expect(schema).toContain("session_record_execution_registration(");
    expect(schema).toContain("execution_registration_id = NULL");
    expect(schema).not.toContain("session_execution_ownerships");
    expect(schema).not.toContain("session_release_execution_ownership(");
  });

  it("keeps retired triggers and duplicate task references out of the schema", () => {
    expect(schema).not.toContain("trg_session_discard_notification_projection");
    expect(schema).not.toContain("session_discard_notification_projection_on_consumed");
    expect(schema).toContain("card_id TEXT REFERENCES cards(id) ON DELETE SET NULL");
    expect(schema).not.toContain("source_checklist_item_id");
    expect(schema).not.toContain("CREATE TABLE IF NOT EXISTS checklist_sections");
    expect(schema).not.toContain("source_task_item_id");
  });

  it("rebases the exact public beta ledger and rejects adjacent or altered histories", async () => {
    const migrations = await loadMigrationManifest();
    const beta = legacyV1Ledger.slice(0, 183);
    expect(buildMigrationPlan(migrations, beta, current)).toEqual({
      state: "current", bootstrap: [], pending: migrations, rebase: true,
    });
    expect(LEGACY_BETA_V1_LEDGER_COUNT).toBe(183);
    expect(LEGACY_BETA_V1_LEDGER_DIGEST).toBe("8fc08a07f1eb85ef9d96f6bd27cf11cbef79793110d5574d2dee3398c771013a");
    expect(computeLedgerDigest(beta)).toBe(LEGACY_BETA_V1_LEDGER_DIGEST);
    const altered = [...beta.slice(0, -1), { ...beta.at(-1)!, checksum: "0".repeat(64) }];
    for (const ledger of [beta.slice(0, -1), legacyV1Ledger.slice(0, 184), altered]) {
      expect(() => buildMigrationPlan(migrations, ledger, current)).toThrow(LEGACY_V1_REFERENCE_SHA);
    }
  });

  it("rebases only the exact pinned v1 ledger onto the baseline", async () => {
    const migrations = await loadMigrationManifest();

    expect(legacyV1Ledger).toHaveLength(LEGACY_V1_LEDGER_COUNT);
    expect(LEGACY_V1_LEDGER_COUNT).toBe(185);
    expect(computeLedgerDigest(legacyV1Ledger)).toBe(LEGACY_V1_LEDGER_DIGEST);
    expect(LEGACY_V1_LEDGER_DIGEST).toBe("85774f274e52b8b7d54153397fad5020630184a5b3c8e59b06ebb38c2dfada71");
    expect(buildMigrationPlan(migrations, legacyV1Ledger, current)).toMatchObject({
      state: "current",
      bootstrap: [],
      pending: migrations,
      rebase: true,
    });
    const appended = [...migrations, { ...migrations[0]!, id: "999_next.sql", ordinal: migrations.length + 1 }];
    expect(buildMigrationPlan(appended, legacyV1Ledger, current).pending.map((item) => item.id))
      .toEqual(appended.map((item) => item.id));
  });

  it("stops on any other, partial or missing ledger and names the pinned v1 commit", async () => {
    const migrations = await loadMigrationManifest();
    const last = legacyV1Ledger.at(-1)!;
    const altered = [...legacyV1Ledger.slice(0, -1), { ...last, checksum: "0".repeat(64) }];
    const extra = [...legacyV1Ledger, { ...last, ordinal: 186, migration_id: "184_extra.sql" }];

    for (const ledger of [altered, extra, legacyV1Ledger.slice(0, -1), legacyV1Ledger.slice(0, 1), []]) {
      expect(() => buildMigrationPlan(migrations, ledger, current)).toThrow(LEGACY_V1_REFERENCE_SHA);
    }
    expect(() => buildMigrationPlan(migrations, legacyV1Ledger, { ...current, cardReports: null }))
      .toThrow(LEGACY_V1_REFERENCE_SHA);
    expect(() => buildMigrationPlan(migrations, legacyV1Ledger, empty)).toThrow(LEGACY_V1_REFERENCE_SHA);
  });

  it("plans an empty database and a baseline ledger without rebasing", async () => {
    const migrations = await loadMigrationManifest();
    const appended = [...migrations, { ...migrations[0]!, id: "999_next.sql", ordinal: migrations.length + 1 }];

    expect(buildMigrationPlan(migrations, [], empty))
      .toEqual({ state: "empty", bootstrap: [], pending: migrations });
    expect(buildMigrationPlan(migrations, ledgerOf(migrations), current))
      .toEqual({ state: "current", bootstrap: [], pending: [] });
    expect(buildMigrationPlan(appended, ledgerOf(migrations), current))
      .toEqual({ state: "current", bootstrap: [], pending: [appended.at(-1)] });
    expect(() => buildMigrationPlan(migrations, ledgerOf(migrations), empty))
      .toThrow("complete migration ledger conflicts with empty schema");
  });

  it("rejects ambiguous physical schema and applied checksum drift", async () => {
    const migrations = await loadMigrationManifest();
    expect(() => classifySchemaState({ ...empty, sessions: "r" })).toThrow(
      "ambiguous database schema state",
    );
    expect(() => validateLedger(migrations, [{
      migration_id: migrations[0]!.id,
      checksum: "0".repeat(64),
      ordinal: 1,
    }])).toThrow("applied migration checksum differs");
  });

});

 it("pins owned external agent tables in the fresh schema", () => {
   expect(schema).toContain("owner_email TEXT NOT NULL REFERENCES users(email)");
   expect(schema).toContain("token_hash TEXT NOT NULL UNIQUE");
 });

 it("pins card color schema keys to the shared palette", () => {
   const checkValues = schema.match(/CHECK \(color IN \(([^)]+)\)\)/)?.[1];
   const defaultValues = schema.match(/ALTER COLUMN color SET DEFAULT \(\(ARRAY\[([^\]]+)\]/)?.[1];
   const keysIn = (value: string | undefined) => [...(value ?? "").matchAll(/'([^']+)'/g)].map(match => match[1]);
   expect(keysIn(checkValues)).toEqual(CARD_COLOR_KEYS);
   expect(keysIn(defaultValues)).toEqual(CARD_COLOR_KEYS);
 });

 it("pins card numbering in the fresh schema", () => {
   expect(schema).toContain("CREATE SEQUENCE IF NOT EXISTS cards_number_seq AS INTEGER;");
   expect(schema).toContain("ALTER TABLE cards ALTER COLUMN number SET DEFAULT nextval('cards_number_seq');");
   expect(schema).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_cards_number ON cards(number);");
   expect(schema).toContain("cards_live_number_check");
 });
