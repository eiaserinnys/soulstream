import { multiUserState } from "../settings/multi_user.js";
import { ensureAtomSkillBranch } from "./atom_skill_branches.js";
import { checkPersonKeys } from "./atom_person_keys.js";
import { retryAtomHandovers } from "./atom_handover.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { AtomAdminError } from "./atom_admin_client.js";
import { AtomConnectionConflict, createAtomConnectionRepository } from "./atom_connection_repository.js";
import { readAtomPermissionSnapshot } from "./atom_permission_description.js";
import { AtomPermissionError, type PermissionPreview } from "./atom_permission_sync.js";
import { AtomSyncConflict, createAtomPermissionSync, localAtomFingerprint } from "./atom_sync_service.js";

const interval = 30_000;
const maxRetry = 300_000;

type ConnectionState = {
  version: number;
  server_url: string;
  auto_sync: boolean;
  last_success_at: Date | null;
  last_error: string | null;
  sync_behind_since: Date | null;
  sync_local_fingerprint: string | null;
  sync_problems: PermissionPreview["problems"];
};

export async function readAtomAutoSync(sql: LivePostgresSql) {
  const [row] = await sql<ConnectionState[]>`
    SELECT version, server_url, auto_sync, last_success_at, last_error, sync_behind_since,
      sync_local_fingerprint, sync_problems
    FROM atom_connection`;
  return row;
}

export async function readEnabledAtomAutoSync(sql: LivePostgresSql, cachedRevision: string | null = null) {
  const [row] = await sql<(Pick<ConnectionState,
    "version" | "server_url" | "last_error" | "sync_behind_since" | "sync_local_fingerprint"
  > & {
    revision: string;
    sync_retry_at: Date | null;
    sync_failures: number;
    sync_ancestors: Array<[string, string[], string]> | null;
  })[]>`
    SELECT version, server_url, last_error, sync_behind_since, sync_local_fingerprint,
      xmin::text AS revision, sync_retry_at, sync_failures,
      CASE WHEN xmin::text IS DISTINCT FROM ${cachedRevision} THEN sync_ancestors END AS sync_ancestors
    FROM atom_connection
    WHERE auto_sync`;
  return row;
}

type Dependencies = {
  sql: () => Promise<LivePostgresSql>;
  config: () => Promise<{ atom_enabled: boolean; atom_server_url: string }>;
  mcpConfigChanged?: () => void;
  issuer: string;
  now?: () => Date;
  warn: (message: string) => void;
};

export function createAtomAutoSync(dependencies: Dependencies) {
  const sync = createAtomPermissionSync(dependencies, dependencies.issuer);
  const now = dependencies.now ?? (() => new Date());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let inFlight: Promise<void> | undefined;
  let cachedTree: { revision: string; ancestors: ReadonlyMap<string, string[]> | null } | undefined;

  async function turn() {
    const sql = await dependencies.sql();
    const row = await readEnabledAtomAutoSync(sql, cachedTree?.revision);
    if (!row?.sync_local_fingerprint) {
      cachedTree = undefined;
      return;
    }
    // PostgreSQL gives each committed update a new row version. The query
    // returns the tree and its revision from the same visible row.
    if (cachedTree?.revision !== row.revision) {
      cachedTree = {
        revision: row.revision,
        ancestors: row.sync_ancestors && new Map(row.sync_ancestors.map(([id, parents]) => [id, parents])),
      };
    }
    if (!cachedTree.ancestors) return;
    const config = await dependencies.config();
    const serverUrl = config.atom_server_url.trim().replace(/\/+$/, "");
    const repo = createAtomConnectionRepository(sql);
    if (!config.atom_enabled || serverUrl !== row.server_url || !await repo.hasMappings()) {
      await repo.disableAutoSync(row.version);
      return;
    }
    const snapshot = await readAtomPermissionSnapshot(sql, dependencies.issuer, cachedTree.ancestors, new Set());
    if (snapshot.connection?.version !== row.version || !snapshot.mappings.length) return;
    if (localAtomFingerprint(snapshot) === row.sync_local_fingerprint && !row.last_error) {
      if (row.sync_behind_since) await sql`UPDATE atom_connection SET sync_behind_since = NULL
        WHERE version = ${row.version} AND sync_local_fingerprint = ${row.sync_local_fingerprint}`;
      return;
    }
    const at = now();
    await sql`UPDATE atom_connection SET sync_behind_since = COALESCE(sync_behind_since, ${at})
      WHERE version = ${row.version} AND auto_sync`;
    if (row.sync_retry_at && row.sync_retry_at > at) return;

    try {
      const result = await sync({ automatic: true, version: row.version, baseline: row.sync_local_fingerprint, takeOverSubjects: [] },
        { enabled: true, serverUrl, sql, repo });
      if (result.state === "changed") return;
    } catch (error) {
      if (error instanceof AtomConnectionConflict ||
          (error instanceof AtomPermissionError && error.reason === "sync_running")) return;
      const reason = error instanceof AtomAdminError || error instanceof AtomPermissionError ||
        error instanceof AtomSyncConflict ? error.reason : "operation_failed";
      const retryAt = new Date(now().getTime() + Math.min(interval * 2 ** row.sync_failures, maxRetry));
      await sql`UPDATE atom_connection SET last_error = ${reason}, last_attempt_at = ${at},
        sync_retry_at = ${retryAt}, sync_failures = LEAST(sync_failures + 1, 5)
        WHERE version = ${row.version} AND auto_sync`;
    }
  }

  function tick() {
    inFlight ??= turn().catch(() => {
      dependencies.warn("Could not check Atom auto-sync status");
    }).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  let nextCheck = 0;
  let checking: Promise<void> | undefined;
  let branchServer: string | undefined;
  const checkedBranches = new Map<string, string>();
  const retryAfter = new Map<string, number>();
  async function ensureBranches() {
    const sql = await dependencies.sql();
    const [connection] = await sql<{ server_url: string }[]>`SELECT server_url FROM atom_connection WHERE auto_sync`;
    if (connection?.server_url !== branchServer) {
      branchServer = connection?.server_url;
      checkedBranches.clear();
      retryAfter.clear();
    }
    if (!connection) return;
    if (!(await multiUserState(sql)).enabled) return;
    // Branch rows survive a server switch. Only skip IDs verified on this server.
    const users = await sql<{ id: string; nodes: string[] }[]>`
      SELECT u.id, ARRAY(SELECT atom_node_id FROM atom_skill_branches WHERE user_id=u.id) AS nodes
      FROM users u WHERE NOT disabled AND lower(email) <> 'owner@local'`;
    for (const user of users) {
      const checked = checkedBranches.get(user.id);
      if (checked && user.nodes.includes(checked)) continue;
      if ((retryAfter.get(user.id) ?? 0) > now().getTime()) continue;
      const result = await ensureAtomSkillBranch(dependencies, user.id);
      if ("nodeId" in result) {
        checkedBranches.set(user.id, result.nodeId);
        retryAfter.delete(user.id);
        continue;
      }
      dependencies.warn(`Could not create Atom skill branch: ${result.reason}`);
      if (["disconnected", "instruction_key_required", "parent_moved", "parent_readable", "privacy_unknown"].includes(result.reason)) return;
      if (result.reason === "no_account" || result.reason === "atom_write_required") {
        retryAfter.set(user.id, now().getTime() + 60 * 60_000);
      }
    }
  }
  function checkKeys() {
    if (checking || now().getTime() < nextCheck) return;
    nextCheck = now().getTime() + maxRetry;
    checking = Promise.all([
      checkPersonKeys(dependencies).catch(() => dependencies.warn("Could not check Atom person keys")),
      ensureBranches().catch(() => dependencies.warn("Could not check Atom skill branches")),
    ]).then(() => undefined)
      .finally(() => { checking = undefined; });
  }
  let departures: Promise<void> | undefined;
  function retryDepartures() {
    departures ??= dependencies.sql().then(sql => retryAtomHandovers(sql as unknown as SqlClient, async () => ({
      ...await dependencies.config(), soulstream_public_url: dependencies.issuer,
    }))).catch(() => dependencies.warn("Could not process Atom handovers"))
      .finally(() => { departures = undefined; });
  }

  function schedule() {
    timer = setTimeout(async () => {
      retryDepartures();
      checkKeys();
      await tick();
      if (started) schedule();
    }, interval);
    timer.unref();
  }

  return {
    tick,
    start() {
      if (started) return;
      started = true;
      retryDepartures();
      checkKeys();
      schedule();
    },
    async stop() {
      started = false;
      clearTimeout(timer);
      timer = undefined;
      await Promise.all([inFlight, departures, checking]);
    },
  };
}
