import { recordChange } from "../audit/audit_writer.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export const ATOM_SKILL_BRANCH_LOCK = 18492;

type Connection = { version: number; server_url: string | null; auto_sync: boolean; last_success_at: Date | null; import_decision: "imported" | "skipped" | null; handover_pending: boolean };

export class AtomConnectionConflict extends Error {
  constructor(readonly reason: "stale_version" | "folder_missing" | "branch_taken" | "mapping_missing" | "disconnected" | "profile_missing" | "follow_missing" | "sync_required" | "no_mappings") {
    super(reason);
  }
}

export function createAtomConnectionRepository(sql: LivePostgresSql) {
  const begin = sql.begin?.bind(sql);
  if (!begin) throw new Error("Atom connections require database transactions");

  async function connection(query = sql) {
    const [row] = await query<Connection[]>`SELECT version, server_url, auto_sync, last_success_at, import_decision,
      EXISTS (SELECT 1 FROM atom_import_handovers WHERE kind = 'grant' AND grant_snapshot IS NOT NULL) AS handover_pending
      FROM atom_connection`;
    return row;
  }

  async function edit<T>(
    expectedVersion: number | null,
    email: string,
    change: (tx: LivePostgresSql, current: Connection | undefined, actorId: string | null) => Promise<T>,
  ): Promise<T> {
    return begin!(async tx => {
      // An empty connection has no row to lock. Serialize initial setup with other edits.
      await tx`LOCK TABLE atom_connection IN SHARE ROW EXCLUSIVE MODE`;
      const current = await connection(tx);
      if ((current?.version ?? null) !== expectedVersion) {
        throw new AtomConnectionConflict("stale_version");
      }
      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${email}`;
      return change(tx, current, actor?.id ?? null);
    });
  }

  async function clear(tx: LivePostgresSql) {
    await tx`UPDATE atom_person_keys SET secret=NULL, updated_at=now() WHERE secret IS NOT NULL`;
    await tx`UPDATE handovers SET atom_state='not_connected', atom_retry_at=NULL, atom_error=NULL
      WHERE ended_at IS NULL OR atom_retry_at IS NOT NULL`;
    // A missing node on the next server is not proof that a previous deletion succeeded.
    await tx`DELETE FROM handover_items WHERE kind='atom_branch' AND decision IS NULL`;
    await tx`DELETE FROM atom_branch_mappings`;
    // Import decisions live on the connection and handovers cascade from it.
    await tx`DELETE FROM atom_connection`;
  }

  function auditAutoSync(tx: LivePostgresSql, enabled: boolean, actorId?: string | null) {
    return recordChange(tx, {
      action: "atom.auto_sync.toggle", channel: actorId === undefined ? "system" : "web",
      userId: actorId ?? undefined, itemKind: "atom_connection", reason: JSON.stringify({ enabled }),
    });
  }

  return {
    connection,
    async readKey(serverUrl: string) {
      const [row] = await sql<{ admin_key: string }[]>`
        SELECT admin_key FROM atom_connection WHERE server_url = ${serverUrl}`;
      return row?.admin_key;
    },
    async hasMappings() {
      const rows = await sql`SELECT 1 FROM atom_branch_mappings LIMIT 1`;
      return rows.length > 0;
    },
    async catalog() {
      return {
        folders: await sql`SELECT id, name FROM folders ORDER BY name, id`,
        mappings: await sql`
          SELECT atom_node_id AS "branchId", atom_node_title AS "branchTitle", folder_id AS "folderId"
          FROM atom_branch_mappings ORDER BY atom_node_title, atom_node_id`,
        people: await sql`SELECT id, COALESCE(display_name, email) AS name, email, is_admin AS admin
          FROM users WHERE NOT disabled ORDER BY name, id`,
        groups: await sql`SELECT id, name FROM groups ORDER BY name, id`,
        issuers: await sql<{ issuer: string }[]>`SELECT issuer FROM oidc_providers WHERE enabled`,
      };
    },
    setAutoSync(version: number, email: string, serverUrl: string, enabled: boolean) {
      return edit(version, email, async (tx, current, actorId) => {
        if (current?.server_url !== serverUrl) throw new AtomConnectionConflict("disconnected");
        if (enabled) {
          const [ready] = await tx`SELECT 1 FROM atom_connection WHERE sync_local_fingerprint IS NOT NULL`;
          if (!ready) throw new AtomConnectionConflict("sync_required");
          const [mapping] = await tx`SELECT 1 FROM atom_branch_mappings LIMIT 1`;
          if (!mapping) throw new AtomConnectionConflict("no_mappings");
        }
        const [changed] = await tx`UPDATE atom_connection SET auto_sync = ${enabled},
          version = nextval('atom_connection_version_seq'), sync_retry_at = NULL, sync_failures = 0,
          sync_behind_since = CASE WHEN ${enabled} THEN sync_behind_since ELSE NULL END,
          last_error = CASE WHEN ${enabled} THEN last_error ELSE NULL END
          WHERE auto_sync <> ${enabled} RETURNING id`;
        if (changed) await auditAutoSync(tx, enabled, actorId);
      });
    },
    async disableAutoSync(version: number) {
      await begin!(async tx => {
        const [changed] = await tx`UPDATE atom_connection SET auto_sync = FALSE, sync_behind_since = NULL,
          last_error = NULL, sync_retry_at = NULL, sync_failures = 0
          WHERE version = ${version} AND auto_sync RETURNING id`;
        if (changed) await auditAutoSync(tx, false);
      });
    },
    save(version: number | null, email: string, serverUrl: string, key: string) {
      return edit(version, email, async (tx, current, actorId) => {
        const replacingServer = current && current.server_url !== serverUrl;
        if (replacingServer) await clear(tx);
        await tx`
          INSERT INTO atom_connection (admin_key, server_url, updated_by, version)
          VALUES (${key}, ${serverUrl}, ${actorId}, nextval('atom_connection_version_seq'))
          ON CONFLICT (id) DO UPDATE SET admin_key = EXCLUDED.admin_key,
            updated_by = EXCLUDED.updated_by, version = EXCLUDED.version, auto_sync = FALSE,
            last_success_at = NULL, last_applied_fingerprint = NULL, last_attempt_at = NULL, last_error = NULL,
            sync_ancestors = NULL, sync_local_fingerprint = NULL, sync_behind_since = NULL,
            sync_retry_at = NULL, sync_failures = 0, sync_problems = '[]'`;
        if (current?.auto_sync) await auditAutoSync(tx, false, actorId);
        await recordChange(tx, {
          action: replacingServer ? "atom.connection.switch" : current ? "atom.connection.replace" : "atom.connection.connect",
          channel: "web",
          userId: actorId ?? undefined,
          itemKind: "atom_connection",
        });
      });
    },
    disconnect(version: number, email: string) {
      return edit(version, email, async (tx, current, actorId) => {
        await clear(tx);
        if (current?.auto_sync) await auditAutoSync(tx, false, actorId);
        await recordChange(tx, {
          action: "atom.connection.disconnect", channel: "web", userId: actorId ?? undefined,
          itemKind: "atom_connection",
        });
      });
    },
    async skillIds() {
      const rows = await sql<{ atom_node_id: string }[]>`SELECT atom_node_id FROM atom_skill_branches`;
      return new Set(rows.map(row => row.atom_node_id));
    },
    map(
      version: number,
      email: string,
      serverUrl: string,
      branch: { id: string; title: string; ancestorIds?: string[] },
      folderId: string,
      previousBranchId?: string,
    ) {
      return edit(version, email, async (tx, current, actorId) => {
        if (current?.server_url !== serverUrl) throw new AtomConnectionConflict("disconnected");
        // A newly visible Atom node may still have an uncommitted ownership row.
        await tx`SELECT pg_advisory_xact_lock_shared(${ATOM_SKILL_BRANCH_LOCK}::int, hashtext(current_schema()))`;
        const [privateNode] = await tx`SELECT 1 FROM atom_skill_branches
          WHERE atom_node_id = ANY(${[branch.id, ...(branch.ancestorIds ?? [])]}::uuid[]) LIMIT 1`;
        if (privateNode) throw new AtomConnectionConflict("branch_taken");
        const [folder] = await tx`SELECT id FROM folders WHERE id = ${folderId} FOR KEY SHARE`;
        if (!folder) throw new AtomConnectionConflict("folder_missing");
        if (previousBranchId) {
          const [removed] = await tx`DELETE FROM atom_branch_mappings
            WHERE atom_node_id = ${previousBranchId} RETURNING atom_node_id`;
          if (!removed) throw new AtomConnectionConflict("mapping_missing");
        }
        const [added] = await tx`INSERT INTO atom_branch_mappings (atom_node_id, atom_node_title, folder_id)
          VALUES (${branch.id}, ${branch.title}, ${folderId})
          ON CONFLICT DO NOTHING RETURNING atom_node_id`;
        if (!added) throw new AtomConnectionConflict("branch_taken");
        await tx`UPDATE atom_connection SET version = nextval('atom_connection_version_seq'), updated_by = ${actorId}`;
        await recordChange(tx, {
          action: previousBranchId ? "atom.mapping.change" : "atom.mapping.add",
          channel: "web", userId: actorId ?? undefined, itemKind: "atom_branch_mapping",
          itemId: branch.id, reason: folderId,
        });
      });
    },
    /** Records the choice only. The next sync makes, limits and switches the key. */
    setProfileKey(
      version: number | null,
      email: string,
      profileId: string,
      choice: { enabled: false } | { enabled: true; follow: { kind: "nobody" } | { kind: "user" | "group"; id: string } },
    ) {
      return edit(version, email, async (tx, current, actorId) => {
        if (!choice.enabled) {
          const [row] = await tx`UPDATE atom_profile_keys SET enabled = FALSE WHERE profile_id = ${profileId} RETURNING profile_id`;
          if (!row) {
            const [profile] = await tx`SELECT id FROM mcp_profiles WHERE id = ${profileId} FOR KEY SHARE`;
            if (!profile) throw new AtomConnectionConflict("profile_missing");
            return;
          }
        } else {
          if (!current) throw new AtomConnectionConflict("disconnected");
          const [profile] = await tx`SELECT id FROM mcp_profiles WHERE id = ${profileId} FOR KEY SHARE`;
          if (!profile) throw new AtomConnectionConflict("profile_missing");
          const { follow } = choice;
          const userId = follow.kind === "user" ? follow.id : null;
          const groupId = follow.kind === "group" ? follow.id : null;
          const [target] = follow.kind === "nobody" ? [true] : follow.kind === "user"
            ? await tx`SELECT id FROM users WHERE id = ${userId} AND NOT disabled FOR KEY SHARE`
            : await tx`SELECT id FROM groups WHERE id = ${groupId} FOR KEY SHARE`;
          if (!target) throw new AtomConnectionConflict("follow_missing");
          await tx`INSERT INTO atom_profile_keys (profile_id, follow_kind, user_id, group_id)
            VALUES (${profileId}, ${follow.kind}, ${userId}, ${groupId})
            ON CONFLICT (profile_id) DO UPDATE SET enabled = TRUE, follow_kind = EXCLUDED.follow_kind,
              user_id = EXCLUDED.user_id, group_id = EXCLUDED.group_id`;
        }
        await tx`UPDATE atom_connection SET version = nextval('atom_connection_version_seq'), updated_by = ${actorId}`;
        await recordChange(tx, {
          action: choice.enabled ? "atom.profile_key.turn_on" : "atom.profile_key.turn_off",
          channel: "web", userId: actorId ?? undefined, itemKind: "mcp_profile", itemId: profileId,
          ...(choice.enabled && { reason: choice.follow.kind }),
        });
      });
    },
    unmap(version: number, email: string, branchId: string) {
      return edit(version, email, async (tx, _current, actorId) => {
        const [removed] = await tx`DELETE FROM atom_branch_mappings
          WHERE atom_node_id = ${branchId} RETURNING folder_id`;
        if (!removed) throw new AtomConnectionConflict("mapping_missing");
        await tx`UPDATE atom_connection SET version = nextval('atom_connection_version_seq'), updated_by = ${actorId}`;
        const [disabled] = await tx`UPDATE atom_connection SET auto_sync = FALSE, sync_behind_since = NULL,
          last_error = NULL, sync_retry_at = NULL, sync_failures = 0 WHERE auto_sync
          AND NOT EXISTS (SELECT 1 FROM atom_branch_mappings) RETURNING id`;
        if (disabled) await auditAutoSync(tx, false, actorId);
        await recordChange(tx, {
          action: "atom.mapping.remove", channel: "web", userId: actorId ?? undefined,
          itemKind: "atom_branch_mapping", itemId: branchId,
        });
      });
    },
  };
}
