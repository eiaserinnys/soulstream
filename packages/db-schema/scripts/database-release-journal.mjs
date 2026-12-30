import { createHash, randomUUID } from "node:crypto";
import {
  open as fsOpen,
  readFile,
  rename as fsRename,
  unlink as fsUnlink,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  databaseReleaseJournalLockPath,
  withDatabaseReleaseLease,
} from "./database-release-lock.mjs";
import {
  fingerprintInventory,
  canonicalInventoryDigest,
  inspectUserObjectInventory,
} from "./database-release-inventory.mjs";
import {
  assertUnchangedZeroEffectPreflight,
  inventoryObjectCount,
  migrationIdentity,
  planIdentity,
  sameJson,
} from "./database-release-plan-identity.mjs";
import { readHanielReleaseEvidence, readStringList } from "./database-release-evidence.mjs";
import {
  INSTALLER_DATABASE_AUTHORITY,
  assertInstallerQuiescence,
  databaseReleaseAuthority,
} from "./database-release-installer.mjs";
import { classifyMigrationSql, onlineOperations } from "./migration-additive.mjs";

export { fingerprintInventory, inspectUserObjectInventory };
export const DATABASE_RELEASE_SCHEMA_VERSION = "soulstream.database-release.v1";

export function plannedSchemaWorkCount(journal) {
  const migrations = journal.planned_migrations ?? [
    ...(journal.bootstrap_migrations ?? []), ...(journal.pending_migrations ?? []),
  ];
  return migrations.length
    + (journal.required_subphases ?? []).length;
}

export function requiresQuiescence(journal) {
  return journal.operation === "upgrade" && plannedSchemaWorkCount(journal) > 0
    && journal.additive_only !== true;
}

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required for database release`);
  return value;
}

export function databaseReleaseJournalPath(env = process.env) {
  return resolve(required(env, "HANIEL_BACKUP_DIR"), "database-release.json");
}

function archiveToken(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
}

function journalDigest(journal) {
  return createHash("sha256").update(JSON.stringify(journal)).digest("hex");
}

export function databaseReleaseJournalArchivePath(path, journal) {
  return resolve(
    dirname(path),
    `database-release.archive-${archiveToken(journal.request_id)}`
      + `-${archiveToken(journal.target_head)}-r${journal.revision}.json`,
  );
}

export function journalIdentity(env, operation, authority) {
  // The installer has no Haniel deployment journal; its identity keeps the key
  // with null so the Haniel identity shape and old journal comparisons stay.
  const installer = databaseReleaseAuthority(authority) === INSTALLER_DATABASE_AUTHORITY;
  return {
    request_id: required(env, "HANIEL_REQUEST_ID"),
    repo: required(env, "HANIEL_DEPLOY_REPO"),
    release_id: required(env, "HANIEL_RELEASE_ID"),
    operation,
    previous_head: required(env, "HANIEL_PREVIOUS_HEAD"),
    target_head: required(env, "HANIEL_TARGET_HEAD"),
    manifest_checksum: required(env, "HANIEL_MANIFEST_DIGEST"),
    database_contract_checksum: required(env, "HANIEL_DATABASE_CONTRACT_DIGEST"),
    haniel_journal_path: installer ? null : required(env, "HANIEL_DEPLOYMENT_JOURNAL"),
    affected_services: readStringList(env, "HANIEL_DATABASE_AFFECTED_SERVICES"),
    required_subphases: [],
  };
}

export async function readDatabaseReleaseJournal(path) {
  const value = JSON.parse(await readFile(path, "utf8"));
  if (value?.schema_version !== DATABASE_RELEASE_SCHEMA_VERSION) {
    throw new Error("JOURNAL_GATE_FAILED: database release journal schema differs");
  }
  if (!Number.isInteger(value.revision) || value.revision < 1) {
    throw new Error("JOURNAL_GATE_FAILED: database release journal revision is invalid");
  }
  if (value.affected_services !== undefined) return value;
  const { writer_services: legacyAffectedServices, ...journal } = value;
  return { ...journal, affected_services: legacyAffectedServices };
}

const DEFAULT_FILE_SYSTEM = {
  open: fsOpen,
  rename: fsRename,
  unlink: fsUnlink,
};

async function syncJournalDirectory(path, fileSystem, platform) {
  if (platform === "win32") return;
  const directory = await fileSystem.open(dirname(path), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function writeDatabaseReleaseJournal(
  path,
  journal,
  { fileSystem = DEFAULT_FILE_SYSTEM, platform = process.platform } = {},
) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let handle = null;
  try {
    handle = await fileSystem.open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(journal, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await fileSystem.rename(temporary, path);
    await syncJournalDirectory(path, fileSystem, platform);
    return journal;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    await (fileSystem.unlink ?? fsUnlink)(temporary).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
  }
}

async function rotateTerminalJournal(
  path,
  current,
  { fileSystem = DEFAULT_FILE_SYSTEM, platform = process.platform } = {},
) {
  const archivePath = databaseReleaseJournalArchivePath(path, current);
  try {
    const archived = await readDatabaseReleaseJournal(archivePath);
    assertDatabaseReleaseIdentity(archived, journalIdentityFromJournal(current));
    if (journalDigest(archived) !== journalDigest(current)) {
      throw new Error("JOURNAL_IDENTITY_CONFLICT: terminal archive content differs");
    }
    await fileSystem.unlink(path);
  } catch (error) {
    if (!(error instanceof Error) || error.code !== "ENOENT") throw error;
    await fileSystem.rename(path, archivePath);
  }
  await syncJournalDirectory(path, fileSystem, platform);
  return archivePath;
}

function journalIdentityFromJournal(journal) {
  return {
    request_id: journal.request_id,
    repo: journal.repo,
    release_id: journal.release_id,
    operation: journal.operation,
    previous_head: journal.previous_head,
    target_head: journal.target_head,
    manifest_checksum: journal.manifest_checksum,
    database_contract_checksum: journal.database_contract_checksum,
    haniel_journal_path: journal.haniel_journal_path,
    affected_services: journal.affected_services ?? journal.writer_services,
    required_subphases: journal.required_subphases,
  };
}

function matchesOuterAttemptIdentity(attempt, identity) {
  return attempt?.request_id === identity.request_id
    && attempt.repo === identity.repo
    && attempt.release_id === identity.release_id
    && attempt.previous_head === identity.previous_head
    && attempt.target_head === identity.target_head
    && attempt.manifest_digest === identity.manifest_checksum
    && attempt.expected_operation === identity.operation;
}

function matchesFreshOuterAttempt(outer, identity) {
  return matchesOuterAttemptIdentity(outer, identity)
    && outer.state === "preflight"
    && outer.recovered === false;
}

function matchesRecoveredOuterAttempt(attempt, journal, path) {
  return matchesOuterAttemptIdentity(attempt, journalIdentityFromJournal(journal))
    && attempt.operation === journal.operation
    && resolve(attempt.database_journal_path ?? "") === resolve(path)
    && attempt.state === "failed"
    && attempt.recovered === true;
}

async function retireRecoveredPreflightJournal({ path, current, identity, plan, inventory, now }) {
  if (
    current.repo !== identity.repo
    || current.operation !== identity.operation
    || current.database_contract_checksum !== identity.database_contract_checksum
    || current.haniel_journal_path !== identity.haniel_journal_path
    || !sameJson(current.affected_services, identity.affected_services)
    || !sameJson(current.required_subphases, identity.required_subphases)
  ) {
    throw new Error("JOURNAL_IDENTITY_CONFLICT: database release contract differs");
  }
  let outer;
  try {
    outer = JSON.parse(await readFile(identity.haniel_journal_path, "utf8"));
  } catch {
    throw new Error("JOURNAL_IDENTITY_CONFLICT: outer release evidence is unavailable");
  }
  if (!matchesFreshOuterAttempt(outer, identity)) {
    throw new Error("JOURNAL_IDENTITY_CONFLICT: fresh outer attempt differs");
  }
  const matches = Array.isArray(outer.previous_attempts)
    ? outer.previous_attempts.filter((attempt) => matchesRecoveredOuterAttempt(attempt, current, path))
    : [];
  if (matches.length !== 1) {
    throw new Error("JOURNAL_IDENTITY_CONFLICT: recovered outer attempt differs");
  }
  assertUnchangedZeroEffectPreflight(current, plan, inventory);
  const observed = await readDatabaseReleaseJournal(path);
  if (observed.revision !== current.revision || journalDigest(observed) !== journalDigest(current)) {
    throw new Error("JOURNAL_REVISION_CONFLICT: database release journal changed");
  }
  const occurredAt = now().toISOString();
  const recovered = {
    ...current,
    revision: current.revision + 1,
    status: "recovered",
    last_committed_phase: "recovery",
    history: [
      ...current.history,
      { phase: "recovery", status: "recovered", occurred_at: occurredAt },
    ],
    updated_at: occurredAt,
  };
  await writeDatabaseReleaseJournal(path, recovered);
  await rotateTerminalJournal(path, recovered);
}

export async function createDatabaseReleaseJournal({
  env,
  operation,
  plan,
  inventory,
  now = () => new Date(),
  authority,
}) {
  const path = databaseReleaseJournalPath(env);
  return await withDatabaseReleaseLease(databaseReleaseJournalLockPath(path), async () => {
    const identity = journalIdentity(env, operation, authority);
    try {
      const current = await readDatabaseReleaseJournal(path);
      try {
        assertDatabaseReleaseIdentity(current, identity);
        return current;
      } catch {
        // An upgrade with no planned schema work cannot have changed the
        // database, even if its outer attempt failed before recovery finished.
        // Keep same-request retries under the existing identity rules.
        const abandonedNoOp = current.request_id !== identity.request_id
          && current.operation === "upgrade" && plannedSchemaWorkCount(current) === 0;
        if (TERMINAL.has(current.status) || abandonedNoOp) {
          await rotateTerminalJournal(path, current);
        } else {
          await retireRecoveredPreflightJournal({
            path,
            current,
            identity,
            plan,
            inventory,
            now,
          });
        }
      }
    } catch (error) {
      if (!(error instanceof Error) || error.code !== "ENOENT") throw error;
    }
    const occurredAt = now().toISOString();
    const bootstrap = (plan.bootstrap ?? []).map(migrationIdentity);
    const pending = plan.pending.map(migrationIdentity);
    const targets = new Set(plan.pending.flatMap(item => onlineOperations(item.sql) ?? [])
      .filter(op => op.index).map(op => "public." + op.index));
    const existingTargets = (inventory.objects ?? [])
      .filter(obj => obj.kind === "index" && targets.has(obj.identity));
    const invalidTargets = new Set(existingTargets.filter(obj => obj.index_valid === false));
    const journal = {
      schema_version: DATABASE_RELEASE_SCHEMA_VERSION,
      revision: 1,
      ...identity,
      failed_operation: null,
      pre_schema_fingerprint: fingerprintInventory(inventory),
      ...(targets.size ? { existing_online_indexes: existingTargets
        .filter(obj => !invalidTargets.has(obj)).map(obj => obj.identity) } : {}),
      ...(invalidTargets.size ? { online_retry_fingerprint: canonicalInventoryDigest(
        inventory.objects.filter(obj => !invalidTargets.has(obj)),
      ) } : {}),
      pre_object_count: inventoryObjectCount(inventory),
      bootstrap_migrations: bootstrap,
      pending_migrations: pending,
      planned_migrations: [...bootstrap, ...pending],
      additive_only: pending.length > 0 && bootstrap.length === 0
        && plan.pending.every((item) => classifyMigrationSql(item.sql).additive),
      pre_migration_plan: planIdentity(plan),
      applied_ledger: [],
      quiescence_receipt_digest: null,
      quiescence_owner_instance: null,
      quiescence_nonce: null,
      completed_subphases: [],
      status: "preflight_complete",
      last_committed_phase: "preflight",
      apply_started_at: null,
      apply_committed_at: null,
      error: null,
      history: [{ phase: "preflight", status: "preflight_complete", occurred_at: occurredAt }],
      updated_at: occurredAt,
    };
    await writeDatabaseReleaseJournal(path, journal);
    return journal;
  });
}

const TERMINAL = new Set(["verified", "recovered"]);
const ALLOWED_TRANSITIONS = new Map([
  ["preflight_complete", new Set(["apply_started", "applied_reconciled", "recovered"])],
  ["apply_started", new Set(["apply_failed", "applied", "applied_reconciled", "recovered"])],
  ["apply_failed", new Set(["apply_started", "applied_reconciled", "recovered"])],
  ["applied", new Set(["verified", "recovered"])],
  ["applied_reconciled", new Set(["verified", "recovered"])],
]);

function assertTransition(current, status, expectedRevision, expectedStatuses) {
  if (expectedRevision !== undefined && current.revision !== expectedRevision) {
    throw new Error("JOURNAL_REVISION_CONFLICT: database release journal changed");
  }
  if (expectedStatuses && !expectedStatuses.includes(current.status)) {
    throw new Error("JOURNAL_STATE_CONFLICT: database release status differs");
  }
  if (TERMINAL.has(current.status) || !ALLOWED_TRANSITIONS.get(current.status)?.has(status)) {
    throw new Error(`JOURNAL_STATE_CONFLICT: ${current.status} cannot transition to ${status}`);
  }
}

export async function transitionDatabaseReleaseJournal(
  path,
  status,
  {
    phase,
    details = {},
    error = null,
    now = () => new Date(),
    expectedRevision,
    expectedStatuses,
  } = {},
) {
  return await withDatabaseReleaseLease(databaseReleaseJournalLockPath(path), async () => {
    const current = await readDatabaseReleaseJournal(path);
    assertTransition(current, status, expectedRevision, expectedStatuses);
    const occurredAt = now().toISOString();
    const next = {
      ...current,
      ...details,
      revision: current.revision + 1,
      status,
      last_committed_phase: phase ?? current.last_committed_phase,
      error,
      history: [
        ...current.history,
        { phase: phase ?? current.last_committed_phase, status, occurred_at: occurredAt },
      ],
      updated_at: occurredAt,
    };
    await writeDatabaseReleaseJournal(path, next);
    return next;
  });
}

export function assertDatabaseReleaseIdentity(journal, identity) {
  for (const [key, expected] of Object.entries(identity)) {
    if (JSON.stringify(journal[key]) !== JSON.stringify(expected)) {
      throw new Error(`JOURNAL_IDENTITY_CONFLICT: ${key} differs`);
    }
  }
  return journal;
}

// Retry may subtract planned additions and planned indexes invalid at preflight.
// The full preflight fingerprint still gates the first apply.
function matchesInventory(journal, plan, inventory) {
  if (fingerprintInventory(inventory) === journal.pre_schema_fingerprint) return true;
  if (!inventory.objects || !plan.pending || !sameJson(planIdentity(plan), journal.pre_migration_plan)) return false;
  const operations = plan.pending.flatMap(item => onlineOperations(item.sql) ?? []);
  if (!operations.length) return false;
  const names = new Set(operations.filter(op => op.index).map(op => "public." + op.index));
  for (const identity of journal.existing_online_indexes ?? []) names.delete(identity);
  const expected = journal.online_retry_fingerprint ?? journal.pre_schema_fingerprint;
  const remaining = inventory.objects.filter(obj => obj.kind !== "index" || !names.has(obj.identity));
  if (canonicalInventoryDigest(remaining) === expected) return true;
  if (!operations.some(op => !op.index)) return false;
  const beforeExtension = remaining.filter(({ kind, identity }) => {
    if (kind === "extension") return identity !== "pg_trgm";
    return !(["operator_class", "operator_family"].includes(kind)
      && ["public.gin_trgm_ops", "public.gist_trgm_ops"].includes(identity));
  });
  return canonicalInventoryDigest(beforeExtension) === expected;
}

export function classifyLedgerReconciliation(journal, plan, inventory) {
  const expected = journal.planned_migrations ?? journal.pending_migrations;
  const ledger = new Map(plan.ledger.map((row) => [row.migration_id, row]));
  if (expected.length === 0) {
    return fingerprintInventory(inventory) === journal.pre_schema_fingerprint ? "full" : "ambiguous";
  }
  const present = expected.filter((item) => ledger.has(item.id));
  if (present.length === 0) {
    return matchesInventory(journal, plan, inventory)
      ? "none"
      : "ambiguous";
  }
  if (present.length !== expected.length) return "ambiguous";
  const exact = expected.every((item) => {
    const row = ledger.get(item.id);
    return row?.checksum === item.checksum && row?.release_id === journal.release_id;
  });
  return exact ? "full" : "ambiguous";
}

export async function assertDatabaseReleaseApplyGate({
  env,
  operation,
  plan,
  inventory,
  authority,
  systemctlShow,
  platform,
  portOpen,
}) {
  const path = databaseReleaseJournalPath(env);
  const journal = await readDatabaseReleaseJournal(path);
  try {
    assertDatabaseReleaseIdentity(journal, journalIdentity(env, operation, authority));
  } catch (error) {
    throw new Error(`JOURNAL_GATE_FAILED: ${error.message}`);
  }
  if (journal.status !== "apply_started") {
    throw new Error("JOURNAL_GATE_FAILED: apply_started phase is required");
  }
  const expectedRevision = Number(env.HANIEL_DATABASE_JOURNAL_REVISION);
  if (!Number.isInteger(expectedRevision) || expectedRevision !== journal.revision) {
    throw new Error("JOURNAL_GATE_FAILED: journal revision differs");
  }
  if (requiresQuiescence(journal)
    && databaseReleaseAuthority(authority) === INSTALLER_DATABASE_AUTHORITY) {
    // Second live check, inside the advisory lock and before any DDL.
    await assertInstallerQuiescence({
      operation: journal.operation,
      services: journal.affected_services,
      env,
      platform,
      systemctlShow,
      portOpen,
    });
  } else if (requiresQuiescence(journal)) {
    const evidence = await readHanielReleaseEvidence({ env, journal, phase: "apply" });
    if (
      evidence.receipt_digest !== journal.quiescence_receipt_digest
      || evidence.owner_instance !== journal.quiescence_owner_instance
      || evidence.quiescence_nonce !== journal.quiescence_nonce
    ) {
      throw new Error("JOURNAL_GATE_FAILED: quiescence evidence changed");
    }
  }
  const retry = journal.history?.filter(entry => entry.status === "apply_started").length > 1;
  if (fingerprintInventory(inventory) !== journal.pre_schema_fingerprint
      && !(retry && matchesInventory(journal, plan, inventory))) {
    throw new Error("JOURNAL_GATE_FAILED: database inventory changed after preflight");
  }
  const currentPending = plan.pending.map(migrationIdentity);
  const currentBootstrap = (plan.bootstrap ?? []).map(migrationIdentity);
  if (
    JSON.stringify(currentPending) !== JSON.stringify(journal.pending_migrations)
    || JSON.stringify(currentBootstrap) !== JSON.stringify(journal.bootstrap_migrations ?? [])
    || JSON.stringify(planIdentity(plan)) !== JSON.stringify(journal.pre_migration_plan)
  ) {
    throw new Error("JOURNAL_GATE_FAILED: migration plan differs");
  }
  return journal;
}
