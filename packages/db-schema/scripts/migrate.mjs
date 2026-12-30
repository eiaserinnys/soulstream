#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { onlineOperations } from "./migration-additive.mjs";
import { buildOnlineIndexes } from "./online-index.mjs";
import dotenv from "dotenv";
import postgres from "postgres";

import {
  LEGACY_BETA_V1_LEDGER_DIGEST,
  LEGACY_V1_LEDGER_DIGEST,
  MIGRATION_LOCK_ID,
  MIGRATION_LOCK_NAMESPACE,
  buildMigrationPlan,
  canonicalSchemaPath,
  computeLedgerDigest,
  releaseServiceEnvironmentPath,
  loadMigrationManifest,
  readDatabaseUrl,
  readReleaseId,
  validateLedger,
} from "./migration-contract.mjs";
import {
  assertDatabaseReleaseApplyGate,
  inspectUserObjectInventory,
} from "./database-release-journal.mjs";
import { resolveMigrationSchema } from "./database-release-inventory.mjs";
import { databaseReleaseFailure } from "./database-release-result.mjs";

const MODES = new Set([
  "preflight",
  "apply",
  "verify",
  "fresh-install",
  "initialize",
]);
const LEDGER_COLUMNS = [
  "ordinal", "migration_id", "checksum", "release_id", "applied_at", "applied_kind",
];

export async function inspectSchemaShape(sql) {
  const { schema } = await resolveMigrationSchema(sql);
  return inspectResolvedSchemaShape(sql, schema);
}

async function inspectResolvedSchemaShape(sql, schema) {
  if (schema === null) throw new Error("no migration schema in search_path");
  const [relations, columns] = await Promise.all([
    sql`
      WITH relations AS (
        SELECT pg_class.oid, relname, relkind
        FROM pg_class
        JOIN pg_namespace ON pg_namespace.oid = relnamespace
        WHERE nspname = ${schema}
      )
      SELECT
        (SELECT relkind::text FROM relations WHERE relname = 'sessions') AS sessions,
        EXISTS (SELECT 1 FROM relations WHERE relname = 'idx_markdown_documents_folder_id') AS markdown_folder_index,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = (SELECT oid FROM relations WHERE relname = 'sessions')
          AND tgname = 'board_assert_session_ydoc_refs_removed_trigger' AND NOT tgisinternal)
          AS legacy_session_assertion,
        (SELECT relkind::text FROM relations WHERE relname = 'folders') AS folders,
        (SELECT relkind::text FROM relations WHERE relname = 'folder_operations') AS folder_operations,
        (SELECT relkind::text FROM relations WHERE relname = 'cards') AS cards,
        (SELECT relkind::text FROM relations WHERE relname = 'card_reports') AS card_reports,
        (SELECT relkind::text FROM relations WHERE relname = 'card_questions') AS card_questions
    `,
    sql`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = ${schema}
        AND (
          (table_name = 'cards' AND column_name IN ('folder_id', 'request'))
          OR (table_name = 'markdown_documents' AND column_name = 'folder_id')
          OR (table_name = 'sessions' AND column_name = 'card_id')
        )
    `,
  ]);
  return {
    sessions: relations[0]?.sessions ?? null,
    folders: relations[0]?.folders ?? null,
    folderOperations: relations[0]?.folder_operations ?? null,
    cards: relations[0]?.cards ?? null,
    cardReports: relations[0]?.card_reports ?? null,
    cardQuestions: relations[0]?.card_questions ?? null,
    cardsHaveFolderRequest: ['folder_id','request'].every(name=>columns.some(row=>row.table_name==='cards' && row.column_name===name)),
    sessionsHaveCard: columns.some(row=>row.table_name==='sessions' && row.column_name==='card_id'),
    markdownDocumentsHaveFolder: columns.some(row => row.table_name === 'markdown_documents' && row.column_name === 'folder_id'),
    markdownFolderIndex: relations[0]?.markdown_folder_index === true,
    legacySessionAssertion: relations[0]?.legacy_session_assertion === true,
  };
}

export async function readMigrationLedger(sql) {
  return readResolvedLedger(sql, await resolveMigrationSchema(sql));
}

async function readResolvedLedger(sql, { schema, has_ledger }) {
  if (!has_ledger) return [];
  return await sql`
    SELECT migration_id, checksum, release_id, ordinal, applied_at, applied_kind
    FROM ${sql(schema)}.schema_migrations
    ORDER BY ordinal
  `;
}

export async function readMigrationPlan(sql, migrations = null) {
  const inventory = migrations ?? await loadMigrationManifest();
  const target = await resolveMigrationSchema(sql);
  const [ledger, shape] = await Promise.all([
    readResolvedLedger(sql, target),
    inspectResolvedSchemaShape(sql, target.schema),
  ]);
  return {
    migrations: inventory,
    schema: target.schema,
    ledger,
    shape,
    ...buildMigrationPlan(inventory, ledger, shape),
  };
}

async function ensureLedger(sql, schema) {
  await sql`
    CREATE TABLE IF NOT EXISTS ${sql(schema)}.schema_migrations (
      migration_id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
      release_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL UNIQUE CHECK (ordinal > 0),
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      applied_kind TEXT NOT NULL CHECK (
        applied_kind IN ('bootstrap', 'migration', 'fresh_install', 'recovery')
      )
    )
  `;
}

async function recordMigration(sql, schema, migration, releaseId, appliedKind) {
  await sql`
    INSERT INTO ${sql(schema)}.schema_migrations (
      migration_id, checksum, release_id, ordinal, applied_kind
    ) VALUES (
      ${migration.id}, ${migration.sha256}, ${releaseId},
      ${migration.ordinal}, ${appliedKind}
    )
  `;
}

function planReport(mode, plan) {
  return {
    status: "ok",
    mode,
    schema_state: plan.state,
    ledger_count: plan.ledger.length,
    bootstrap: plan.bootstrap.map((item) => item.id),
    pending: plan.pending.map((item) => item.id),
  };
}

const LEGACY_BETA_UPGRADE = `
-- Outbound webhook event delivery.failed: a session delivery closed as dead letter.
--
-- The trigger turns the ledger transition into a webhook delivery in the same
-- transaction, so every writer that dead-letters a row is covered. event_id is
-- the negated enqueue_sequence, which never collides with a positive session
-- event id; a revived row that fails again keeps the same id and is not
-- notified twice.

ALTER TABLE webhook_subscriptions
    DROP CONSTRAINT IF EXISTS webhook_subscriptions_event_types_check;
ALTER TABLE webhook_subscriptions
    ADD CONSTRAINT webhook_subscriptions_event_types_check CHECK (
        cardinality(event_types) > 0
        AND event_types <@ ARRAY[
            'session.reply',
            'session.question',
            'session.failed',
            'session.ended',
            'delivery.failed'
        ]::TEXT[]
    );

CREATE OR REPLACE FUNCTION session_delivery_failed_webhook()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    failed_event_id INTEGER := -(NEW.enqueue_sequence::INTEGER);
BEGIN
    INSERT INTO webhook_deliveries (
        id, subscription_id, session_id, event_id, event_type, payload,
        state, attempt_count, next_attempt_at, window_started_at, created_at
    )
    SELECT
        gen_random_uuid(), subscription.id, NEW.target_session_id, failed_event_id, 'delivery.failed',
        jsonb_build_object(
            'id', subscription.id::TEXT || ':' || NEW.target_session_id || ':' || failed_event_id::TEXT,
            'type', 'delivery.failed',
            'timestamp', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'data', jsonb_build_object(
                'delivery_id', NEW.delivery_id,
                'source_session_id', NEW.source_session_id,
                'target_session_id', NEW.target_session_id,
                'source', NEW.source,
                'state', NEW.state,
                'aggregate_state', NEW.aggregate_state,
                'reason', COALESCE(NEW.dead_letter_reason, NEW.last_error),
                'failed_at', to_char(COALESCE(NEW.dead_lettered_at, NOW()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )
        ),
        'pending', 0, NOW(), NOW(), NOW()
    FROM webhook_subscriptions subscription
    WHERE subscription.target_session_id = NEW.target_session_id
      AND subscription.active
      AND 'delivery.failed' = ANY(subscription.event_types)
    ON CONFLICT (subscription_id, session_id, event_id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS session_delivery_failed_webhook_trigger ON session_deliveries;
CREATE TRIGGER session_delivery_failed_webhook_trigger
AFTER UPDATE ON session_deliveries
FOR EACH ROW
WHEN (
    NEW.aggregate_state = 'dead_letter'
    AND OLD.aggregate_state IS DISTINCT FROM 'dead_letter'
    AND NEW.target_session_id IS NOT NULL
)
EXECUTE FUNCTION session_delivery_failed_webhook();
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS always_load_tools JSONB;
`;

async function rebaseLegacyLedger(sql, schema, baseline, releaseId, env) {
  const rows = await sql`
    SELECT ordinal, migration_id, checksum, release_id, applied_at::text AS applied_at, applied_kind
    FROM ${sql(schema)}.schema_migrations
    ORDER BY ordinal
  `;
  const digest = computeLedgerDigest(rows);
  if (digest !== LEGACY_V1_LEDGER_DIGEST && digest !== LEGACY_BETA_V1_LEDGER_DIGEST) {
    throw new Error("JOURNAL_GATE_FAILED: pinned v1 migration ledger changed");
  }
  const backupDirectory = env.HANIEL_BACKUP_DIR?.trim();
  if (backupDirectory) await writeLedgerBackup(backupDirectory, rows);
  if (digest === LEGACY_BETA_V1_LEDGER_DIGEST) await sql.unsafe(LEGACY_BETA_UPGRADE);
  await sql`DELETE FROM ${sql(schema)}.schema_migrations`;
  await recordMigration(sql, schema, baseline, releaseId, "bootstrap");
}

async function writeLedgerBackup(directory, rows) {
  const lines = [LEDGER_COLUMNS, ...rows.map((row) => LEDGER_COLUMNS.map((column) => row[column]))];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await mkdir(directory, { recursive: true });
  await writeFile(
    resolve(directory, `schema-migrations-v1-backup-${stamp}.tsv`),
    lines.map((values) => `${values.join("\t")}\n`).join(""),
    { flag: "wx", mode: 0o600, flush: true },
  );
}

async function checkedUpgrade(tx, migrations, env, releaseGate) {
  let plan;
  try {
    plan = await readMigrationPlan(tx, migrations);
  } catch (error) {
    throw new Error(`JOURNAL_GATE_FAILED: current migration plan is invalid: ${error.message}`);
  }
  await assertDatabaseReleaseApplyGate({
    ...releaseGate,
    env,
    operation: "upgrade",
    plan,
    inventory: await inspectUserObjectInventory(tx),
  });
  if (plan.state === "empty") {
    throw new Error("normal migration cannot initialize an empty database; use fresh-install");
  }
  return plan;
}

async function recordUpgrade(tx, plan, migrations, releaseId, env) {
  // Place unqualified migration DDL in the same schema as the ledger.
  await tx`
    SELECT set_config('search_path',
      quote_ident(${plan.schema}::text) || ', ' || current_setting('search_path'), true)
  `;
  await ensureLedger(tx, plan.schema);
  let pending = plan.pending;
  if (plan.rebase) {
    await rebaseLegacyLedger(tx, plan.schema, pending[0], releaseId, env);
    pending = pending.slice(1);
  }
  for (const migration of pending) {
    if (!onlineOperations(migration.sql)) await tx.unsafe(migration.sql);
    await recordMigration(tx, plan.schema, migration, releaseId, "migration");
  }
  if (plan.rebase) validateLedger(migrations, await readResolvedLedger(tx, { schema: plan.schema, has_ledger: true }));
}

async function applyPending(sql, migrations, releaseId, env, releaseGate, initial) {
  if (!initial.pending.some(item => onlineOperations(item.sql))) {
    return sql.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_NAMESPACE}, ${MIGRATION_LOCK_ID})`;
      const plan = await checkedUpgrade(tx, migrations, env, releaseGate);
      if (plan.pending.some(item => onlineOperations(item.sql))) {
        throw new Error("JOURNAL_GATE_FAILED: online migration plan changed");
      }
      await recordUpgrade(tx, plan, migrations, releaseId, env);
    });
  }

  // Keep the session lock across autocommit DDL and the atomic ledger write.
  const tx = await sql.reserve();
  try {
    await tx`SELECT pg_advisory_lock(${MIGRATION_LOCK_NAMESPACE}, ${MIGRATION_LOCK_ID})`;
    const plan = await checkedUpgrade(tx, migrations, env, releaseGate);
    await buildOnlineIndexes(tx, plan.pending.flatMap(item => onlineOperations(item.sql) ?? []));
    await tx.unsafe("BEGIN");
    try {
      await recordUpgrade(tx, plan, migrations, releaseId, env);
      await tx.unsafe("COMMIT");
    } catch (error) {
      await tx.unsafe("ROLLBACK");
      throw error;
    }
  } finally {
    try {
      await tx`SELECT pg_advisory_unlock(${MIGRATION_LOCK_NAMESPACE}, ${MIGRATION_LOCK_ID})`;
    } finally {
      tx.release();
    }
  }
}

async function freshInstall(sql, migrations, releaseId, env, releaseGate) {
  return await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_NAMESPACE}, ${MIGRATION_LOCK_ID})`;
    let plan;
    try {
      plan = await readMigrationPlan(tx, migrations);
    } catch (error) {
      throw new Error(`JOURNAL_GATE_FAILED: current migration plan is invalid: ${error.message}`);
    }
    await assertDatabaseReleaseApplyGate({
      ...releaseGate,
      env,
      operation: "fresh_install",
      plan,
      inventory: await inspectUserObjectInventory(tx),
    });
    if (plan.state !== "empty" || plan.ledger.length > 0) {
      throw new Error("fresh-install requires an empty database");
    }
    await tx.unsafe(await readFile(canonicalSchemaPath, "utf8"));
    const checkpoint = await tx`
      UPDATE system_settings
      SET value = jsonb_build_object(
            'state', 'ready',
            'normalization_version', 1,
            'covered_since', to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'backfill_cutoff_event_id', 0,
            'last_session_id', NULL,
            'last_event_id', NULL
          ),
          version = version + 1,
          updated_at = transaction_timestamp(),
          updated_by = 'migration:fresh_install'
      WHERE setting_key = 'session_statistics_projection_v1'
        AND value->>'state' = 'backfilling'
        AND value->'covered_since' = 'null'::jsonb
        AND NOT EXISTS (SELECT 1 FROM events)
    `;
    if (checkpoint.count !== 1) {
      throw new Error("fresh-install session statistics checkpoint initialization failed");
    }
    await ensureLedger(tx, plan.schema);
    for (const migration of migrations) {
      await recordMigration(tx, plan.schema, migration, releaseId, "fresh_install");
    }
    return plan;
  });
}

export async function runMigrations(
  mode,
  {
    env = process.env,
    cwd = process.cwd(),
    sql: injectedSql = null,
    authority,
    systemctlShow,
    platform,
    portOpen,
  } = {},
) {
  if (!MODES.has(mode)) throw new Error(`unknown migration mode: ${mode}`);
  // The executor's authority travels as an option. Reloading the service env
  // below cannot change it.
  const releaseGate = { authority, systemctlShow, platform, portOpen };
  dotenv.config({
    path: releaseServiceEnvironmentPath(env, cwd),
    override: true,
    processEnv: env,
  });
  const migrations = await loadMigrationManifest();
  const releaseId = readReleaseId(env, { required: mode !== "verify" });
  const sql = injectedSql ?? postgres(readDatabaseUrl(env), {
    max: 1,
    idle_timeout: 1,
    connect_timeout: 5,
    onnotice: () => {},
  });

  try {
    const initial = await readMigrationPlan(sql, migrations);
    if (mode === "preflight") {
      return planReport(mode, initial);
    }
    if (mode === "verify") {
      if (initial.pending.length > 0) {
        throw new Error(`migration ledger incomplete: pending=${initial.pending.length}`);
      }
      if (initial.state !== "current") {
        throw new Error(`migration ledger is complete but schema state is ${initial.state}`);
      }
      if (!initial.shape.markdownDocumentsHaveFolder || !initial.shape.markdownFolderIndex
        || initial.shape.legacySessionAssertion) {
        throw new Error("flat folder markdown schema verification failed");
      }
      return planReport(mode, initial);
    }
    if (mode === "fresh-install" || (mode === "initialize" && initial.state === "empty")) {
      await freshInstall(sql, migrations, releaseId, env, releaseGate);
    } else {
      await applyPending(sql, migrations, releaseId, env, releaseGate, initial);
    }
    const finalPlan = await readMigrationPlan(sql, migrations);
    if (finalPlan.pending.length > 0) {
      throw new Error("migration command returned with an incomplete ledger");
    }
    return planReport(mode, finalPlan);
  } finally {
    if (!injectedSql) await sql.end({ timeout: 5 });
  }
}

/**
 * 실패 메시지에서 접속 문자열을 가린다.
 *
 * 마이그레이션 자격증명은 런타임보다 권한이 높을 수 있으므로 `DATABASE_URL`만
 * 가리면 부족하다. 긴 쪽부터 지워 한 값이 다른 값의 부분 문자열이어도
 * 절반만 남는 일이 없게 한다.
 */
export function formatMigrationError(error, env = process.env) {
  let text = error instanceof Error ? error.stack ?? error.message : String(error);
  const candidates = [
    ["MIGRATION_DATABASE_URL", env.MIGRATION_DATABASE_URL?.trim()],
    ["DATABASE_URL", env.DATABASE_URL?.trim()],
  ]
    .filter(([, value]) => Boolean(value))
    .sort(([, a], [, b]) => b.length - a.length);
  for (const [name, value] of candidates) {
    text = text.split(value).join(`[redacted ${name}]`);
  }
  return text;
}

async function main() {
  const mode = process.argv[2];
  const mutating = new Set(["initialize", "fresh-install", "apply", "recover"]);
  try {
    const report = mutating.has(mode)
      ? await import("./release-executor.mjs").then(({ runDatabaseRelease }) => (
        runDatabaseRelease(mode === "fresh-install" ? "initialize" : mode, mode === "fresh-install"
          ? { env: { ...process.env, HANIEL_EXPECTED_DATABASE_OPERATION: "fresh_install" } }
          : {})
      ))
      : await runMigrations(mode);
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(JSON.stringify(mutating.has(mode)
      ? databaseReleaseFailure(error, process.env, mode)
      : { status: "error", mode, message: formatMigrationError(error) }));
    process.exitCode = 1;
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entrypoint) void main();
