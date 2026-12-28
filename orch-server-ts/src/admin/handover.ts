import { SessionDeletionRepository } from "../session/session_deletion_repository.js";
import type { TransactionSql } from "postgres";
import { CardControlPlaneService } from "../cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter, type FolderContentQuerySql } from "../board/folder_content_sql.js";
import { cancelPendingRunsOnArchiveWith } from "../recurring-jobs/repository_runs.js";
import { createProfileUseAccess } from "../session/profile_use_access.js";
import { recordChange } from "../audit/audit_writer.js";
import { isUuid } from "../http/uuid.js";
import { createHash } from "node:crypto";
import { moveHome, type FolderSync } from "../folders/homes.js";
import { evaluateFolders, levels, readFolderGrants, type Folder, readFolderPolicy } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

// Card and session repositories start transactions. A savepoint keeps their writes
// atomic with the decision and its audit record.
function nestedSql(sql: LivePostgresSql) {
  const tx = sql as unknown as TransactionSql<any>;
  return Object.assign(tx.bind(null), {
    array: tx.array,
    json: tx.json,
    unsafe: tx.unsafe,
    begin: <T>(run: (inner: TransactionSql<any>) => Promise<T>) => tx.savepoint(run),
  }) as unknown as LivePostgresSql;
}
export async function canReceiveAgent(
  sql: LivePostgresSql, userId: string, folder: string | null, agentId: string | null,
): Promise<boolean> {
  if (folder && !(await readFolderPolicy(sql, userId)).allows(folder, "use")) return false;
  if (!agentId) return true;
  const access = createProfileUseAccess({ resolveSql: async () => sql, close: async () => {} }, () => {});
  return (await access.resolve({ user: userId })).allows(agentId);
}

export async function inventory(sql: LivePostgresSql, user: string) {
  const rows = await sql<
    { kind: string; item_id: string; title: string; folder: string | null; place: string | null }[]
  >`
    WITH owned(kind,item_id,title,folder) AS (
      SELECT 'home', id, name, NULL::text FROM folders WHERE home_user_id=${user}
      UNION ALL SELECT 'agent_profile', agent_id, name, NULL::text FROM agent_profiles WHERE owner_user_id=${user}
      UNION ALL SELECT 'persistent_session', session_id, COALESCE(NULLIF(display_name,''),session_id), folder_id
        FROM sessions WHERE agent_owner_user_id=${user} AND (
          SELECT marker->'value'->'enabled' FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(metadata)='array' THEN metadata ELSE '[]'::jsonb END
          ) WITH ORDINALITY m(marker,n) WHERE marker->>'type'='persistent_session' ORDER BY n DESC LIMIT 1
        )='true'::jsonb
      UNION ALL SELECT 'recurring_job',job_id,name,folder_id FROM recurring_jobs WHERE owner_user_id=${user} AND archived_at IS NULL
      UNION ALL SELECT 'card',id,title,folder_id FROM cards c WHERE NOT archived AND status NOT IN ('done','cancelled')
        AND (assignee_user_id=${user} OR (status='queued' AND (
          SELECT actor_user_id FROM folder_operations WHERE target_kind='card' AND target_id=c.id
            AND ((operation_type='set_card_status' AND payload_json->>'status'='queued')
              OR (operation_type='create_card' AND payload_json->>'queue'='true'))
          ORDER BY created_at DESC,id DESC LIMIT 1
        ) IN (
          SELECT id::text FROM users WHERE id=${user}
          UNION ALL SELECT email FROM users WHERE id=${user}
          UNION ALL SELECT email FROM user_email_aliases WHERE user_id=${user}
        )))
      UNION ALL SELECT 'external_agent',id::text,name,NULL FROM external_agents WHERE owner_user_id=${user}
      UNION ALL SELECT 'outbound_webhook',w.id::text,w.label,s.folder_id FROM webhook_subscriptions w
        LEFT JOIN sessions s ON s.session_id=w.target_session_id WHERE w.owner_user_id=${user}
      UNION ALL SELECT CASE WHEN g.kind='link' THEN 'access_link' ELSE 'inbound_webhook' END,g.id::text,g.label,s.folder_id
        FROM external_access_grants g LEFT JOIN sessions s ON s.session_id=g.target_session_id
        WHERE g.owner_user_id=${user} AND revoked_at IS NULL
    ) SELECT owned.*,f.name AS place FROM owned LEFT JOIN folders f ON f.id=owned.folder`;
  return rows;
}

export async function saveInventory(sql: LivePostgresSql, user: string) {
  const rows = await inventory(sql, user);
  for (const row of rows) {
    let suggested: string | null = null;
    if (row.folder) {
      const people = await sql<{ id: string; is_admin: boolean }[]>`
        SELECT u.id,u.is_admin FROM folder_operations o JOIN users u ON (
          u.id::text=o.actor_user_id OR u.email=o.actor_user_id OR EXISTS (
            SELECT 1 FROM user_email_aliases a WHERE a.user_id=u.id AND a.email=o.actor_user_id
          ))
        WHERE o.folder_id=${row.folder} AND NOT u.disabled GROUP BY u.id,u.is_admin ORDER BY max(o.created_at) DESC,u.id`;
      for (const person of people) {
        if (person.is_admin || (await readFolderPolicy(sql, person.id)).allows(row.folder, "edit")) {
          suggested = person.id;
          break;
        }
      }
    }
    await sql`INSERT INTO handover_items(handover_id,kind,item_id,title,place,suggested_user_id)
      SELECT id,${row.kind},${row.item_id},${row.title},${row.place ?? row.folder ?? row.kind},${suggested}
      FROM handovers WHERE user_id=${user} AND ended_at IS NULL ON CONFLICT DO NOTHING`;
  }
  return rows.length;
}

// Include archived descendants. The leaver loses implicit ownership, but
// explicit roles still matter if they return.
async function homeAccess(sql: LivePostgresSql, id: string, leaver: string) {
  const folders = await sql<(Folder & { name: string; revision: string })[]>`
    WITH RECURSIVE tree AS (
      SELECT id FROM folders WHERE id=${id}
      UNION SELECT f.id FROM folders f JOIN tree ON f.parent_folder_id=tree.id
    )
    SELECT id,name,kind,parent_folder_id,home_user_id,xmin::text AS revision FROM folders
    WHERE id IN (SELECT id FROM tree) OR id=(SELECT parent_folder_id FROM folders WHERE id=${id})
    ORDER BY id`;
  const root = folders.find(folder => folder.id === id)!;
  const subtree = folders.filter(folder => folder.id !== root.parent_folder_id);
  const people = await sql<{id:string; name:string}[]>`
    SELECT id, COALESCE(NULLIF(trim(display_name),''),email) AS name FROM users WHERE NOT is_admin ORDER BY id`;
  const readers = [];
  for (const person of people) {
    const grants = await readFolderGrants(sql, person.id);
    // Evaluate roles alone for the departing owner, without their implicit home grant.
    const policy = evaluateFolders(person.id === leaver ? "" : person.id, folders, grants);
    const access = Object.fromEntries(subtree.map(folder => [folder.id, policy.explain(folder.id).level] as const));
    const visible = subtree.filter(folder => access[folder.id] !== "none");
    readers.push({ ...person, access, folders: visible.map(f => f.name) });
  }
  const revision = createHash("sha256").update(JSON.stringify([subtree, readers.filter(reader => reader.folders.length)])).digest("hex");
  return { readers, revision, count: subtree.length };
}

export class HomeAccessConflict extends Error {
  constructor(readonly gained: string[], readonly lost: string[]) { super("Home access would change"); }
}

export async function readHandovers(sql: LivePostgresSql) {
  const handovers = await sql<{ id: string; user_id: string; email: string; display_name: string | null;
    started_at: Date; ended_at: Date | null; atom_state: string; atom_branches_pending: boolean }[]>`SELECT h.id,h.user_id,u.email,u.display_name,h.started_at,h.ended_at,h.atom_state,
      (h.ended_at IS NULL AND h.atom_retry_at IS NOT NULL) AS atom_branches_pending
    FROM handovers h JOIN users u ON u.id=h.user_id
    WHERE h.ended_at IS NULL OR h.atom_state IN ('waiting','manual') ORDER BY h.started_at DESC`;
  const items = await sql`
    SELECT i.*, CASE WHEN i.kind='atom_branch' THEN i.xmin::text ELSE COALESCE(p.xmin,s.xmin,j.xmin,c.xmin,g.xmin,w.xmin,e.xmin)::text END AS revision,
      COALESCE(f.created_by_user_id,p.created_by_user_id,s.created_by_user_id,c.created_by_user_id,j.created_by_user_id,maker.id) AS created_by_user_id,
      COALESCE(person.email,j.created_by,'not recorded') AS maker,
      CASE WHEN js.session_id IS NOT NULL THEN 'session' WHEN je.id IS NOT NULL THEN 'external_agent' END AS made_via,
      EXISTS(SELECT 1 FROM atom_profile_keys k WHERE k.profile_id IN (SELECT mcp_profile_id FROM mcp_agent_bindings WHERE agent_id=COALESCE(p.agent_id,s.agent_id) UNION SELECT COALESCE(p.mcp_profile,sp.mcp_profile))
        AND k.user_id=h.user_id) AS atom_follows_leaver
    FROM handover_items i JOIN handovers h ON h.id=i.handover_id
    LEFT JOIN folders f ON i.kind='home' AND f.id=i.item_id
    LEFT JOIN agent_profiles p ON i.kind='agent_profile' AND p.agent_id=i.item_id
    LEFT JOIN sessions s ON i.kind='persistent_session' AND s.session_id=i.item_id
    LEFT JOIN agent_profiles sp ON sp.agent_id=s.agent_id
    LEFT JOIN cards c ON i.kind='card' AND c.id=i.item_id
    LEFT JOIN recurring_jobs j ON i.kind='recurring_job' AND j.job_id=i.item_id
    LEFT JOIN external_access_grants g ON i.kind IN ('access_link','inbound_webhook') AND g.id::text=i.item_id
    LEFT JOIN webhook_subscriptions w ON i.kind='outbound_webhook' AND w.id::text=i.item_id
    LEFT JOIN external_agents e ON i.kind='external_agent' AND e.id::text=i.item_id
    LEFT JOIN sessions js ON js.session_id=j.created_by
    LEFT JOIN external_agents je ON je.id::text=j.created_by
    LEFT JOIN LATERAL (
      SELECT min(candidate::text)::uuid AS id FROM (
        SELECT id AS candidate FROM users WHERE lower(email)=lower(j.created_by)
        UNION SELECT user_id FROM user_email_aliases WHERE lower(email)=lower(j.created_by)
        UNION SELECT js.created_by_user_id UNION SELECT je.owner_user_id
        UNION SELECT user_id FROM audit_entries WHERE action='agent_profile.create' AND result='allowed'
          AND agent_profile_id=p.agent_id
      ) candidates HAVING count(DISTINCT candidate)=1
    ) maker ON true
    LEFT JOIN users person ON person.id=COALESCE(f.created_by_user_id,p.created_by_user_id,s.created_by_user_id,c.created_by_user_id,j.created_by_user_id,maker.id)
    WHERE h.ended_at IS NULL ORDER BY (i.kind='home') DESC,i.kind,i.title,i.id`;
  for (const handover of handovers) {
    const rows = items.filter(item => item.handover_id === handover.id);
    if (!rows.length) continue;
    const current = await inventory(sql, handover.user_id);
    for (const item of rows) {
      if (item.kind === "home" && !item.decision && current.some(row => row.kind === "home" && row.item_id === item.item_id)) {
        const access = await homeAccess(sql, String(item.item_id), handover.user_id);
        item.revision = access.revision;
        item.readers = access.readers.filter(reader => reader.folders.length).map(({ name, folders }) => ({ name, folders }));
      }
      item.still_theirs = item.kind === "atom_branch" ? item.decision == null : current.some(row => row.kind === item.kind && row.item_id === item.item_id);
    }
  }
  return { handovers, items };
}

type Choice = { item_id: string; revision: string; decision: "given" | "kept" | "deleted"; owner_user_id?: string };
export async function decide(
  sql: LivePostgresSql,
  transferAgent: (
    sql: LivePostgresSql,
    kind: string,
    id: string,
    owner: string,
    revision: string,
  ) => Promise<readonly Record<string, unknown>[]>,
  actor: string,
  input: Choice,
  sync?: FolderSync,
) {
  const [item] = await sql<{ kind: string; item_id: string; user_id: string }[]>`
    SELECT i.kind,i.item_id,h.user_id FROM handover_items i JOIN handovers h ON h.id=i.handover_id
    JOIN users u ON u.id=h.user_id WHERE i.id=${input.item_id} AND i.decision IS NULL
      AND h.ended_at IS NULL AND u.disabled FOR UPDATE OF i,h,u`;
  if (!item) return 409;
  const { kind, item_id: id, user_id: user } = item;
  const current = (await inventory(sql, user)).find((row) => row.kind === kind && row.item_id === id);
  if (!current) return 409;
  const give = input.decision === "given";
  const remove = input.decision === "deleted";
  const owner = give ? input.owner_user_id : undefined;
  const rev = input.revision;
  if (give && (!owner || !["home", "agent_profile", "persistent_session", "recurring_job", "card"].includes(kind))) return 422;
  const [recipient] = await sql<{ email: string; is_admin: boolean }[]>`SELECT email,is_admin FROM users
    WHERE id=${owner ?? null} AND NOT disabled FOR SHARE`;
  if (owner && !recipient) return 422;

  if (kind !== "home" && owner && !recipient?.is_admin) {
    const [profile] = await sql<{ agent_id: string }[]>`
      SELECT agent_id FROM agent_profiles WHERE ${kind} = 'agent_profile' AND agent_id=${id}
      UNION ALL SELECT agent_id FROM sessions WHERE ${kind}='persistent_session' AND session_id=${id}
      UNION ALL SELECT agent_id FROM recurring_jobs WHERE ${kind}='recurring_job' AND job_id=${id}`;
    if (!await canReceiveAgent(sql, owner, current.folder, profile?.agent_id ?? null)) return 422;
  }
  async function change() {
    switch (kind) {
      case "home": {
        // Keep the compared tree and role memberships stable through commit.
        await sql`LOCK TABLE folders IN SHARE ROW EXCLUSIVE MODE`;
        await sql`LOCK TABLE role_entries,role_assignments,group_members IN SHARE MODE`;
        const [home] = await sql`SELECT version FROM folders WHERE id=${id} AND home_user_id=${user} FOR UPDATE`;
        if (!home) return [];
        const before = await homeAccess(sql, id, user);
        if (before.revision !== rev) return [];
        if (!give && !remove) return [home];
        if (!sync) throw new Error("Missing home handover provider");
        const to = owner ?? actor;
        await moveHome(nestedSql(sql), sync, { id, version: Number(home.version), from: user, to, actor, archive: remove });
        const after = await homeAccess(sql, id, user);
        const gained: string[] = [], lost: string[] = [];
        for (const person of after.readers) {
          if (person.id === to) {
            if (person.folders.length !== after.count) lost.push(person.name);
            continue;
          }
          const previous = before.readers.find(reader => reader.id === person.id)?.access;
          const changes = Object.entries(person.access).map(([folder, level]) =>
            levels.indexOf(level) - levels.indexOf(previous?.[folder] ?? "none")
          );
          if (changes.some(change => change > 0)) gained.push(person.name);
          if (changes.some(change => change < 0)) lost.push(person.name);
        }
        if (gained.length || lost.length) throw new HomeAccessConflict(gained, lost);
        await sql`UPDATE sessions SET pas_kind='extra' WHERE agent_owner_user_id=${user} AND pas_kind='main'`;
        return [home];
      }
      case "agent_profile":
        if (remove)
          return sql`DELETE FROM agent_profiles WHERE agent_id=${id} AND xmin::text=${rev} RETURNING agent_id`;
        if (owner) return transferAgent(sql, kind, id, owner, rev);
        return sql`SELECT agent_id FROM agent_profiles WHERE agent_id=${id} AND xmin::text=${rev} FOR UPDATE`;
      case "persistent_session":
        if (remove) {
          const rows = await sql`SELECT agent_id FROM sessions WHERE session_id=${id} AND xmin::text=${rev} FOR UPDATE`;
          if (rows.length)
            await new SessionDeletionRepository(
              { resolveSql: async () => nestedSql(sql), close: async () => {} },
              { omitAuditTitle: true },
            ).deleteSession({ sessionId: id, actor: { actorKind: "user", actorSessionId: null, actorUserId: actor } });
          return rows;
        }
        if (owner) return transferAgent(sql, kind, id, owner, rev);
        return sql`SELECT agent_id FROM sessions WHERE session_id=${id} AND xmin::text=${rev} FOR UPDATE`;
      case "recurring_job":
        return sql`UPDATE recurring_jobs SET enabled=false,next_run_at=NULL,version=version+1,updated_at=now(),
          archived_at=CASE WHEN ${remove} THEN now() ELSE archived_at END,
          owner_user_id=COALESCE(${owner ?? null}::uuid,owner_user_id),
          created_idempotency_key=CASE WHEN ${give} THEN gen_random_uuid()::text ELSE created_idempotency_key END,
          owner_email=COALESCE(${recipient?.email ?? null},owner_email),
          execution_caller=CASE WHEN ${give} THEN ${sql.json({ source: "browser", email: recipient?.email })} ELSE execution_caller END
          WHERE job_id=${id} AND xmin::text=${rev} RETURNING job_id`;
      case "card": {
        const [card] = await sql<
          { id: string; status: string }[]
        >`SELECT id,status FROM cards WHERE id=${id} AND xmin::text=${rev} FOR UPDATE`;
        if (!card) return [];
        const service = new CardControlPlaneService(createFolderContentSqlAdapter(nestedSql(sql)), {
          appendEventTx: async () => {
            throw new Error("Human handovers cannot append session events");
          },
        });
        const params = {
          omitAuditTitle: true,
          cardId: id,
          actorKind: "user" as const,
          actorUserId: actor,
          actorSessionId: null,
        };
        if (card.status === "queued") await service.setCardStatus({ ...params, status: "todo" });
        if (owner) await service.patchCard({ ...params, assignee: { kind: "human", userId: owner } });
        if (remove) await service.patchCard({ ...params, archived: true });
        return [{ id: card.id } as Record<string, unknown>];
      }
      case "external_agent": {
        const rows = await sql`SELECT id FROM external_agents WHERE id=${id} AND owner_user_id=${user}
          AND xmin::text=${rev} FOR UPDATE`;
        if (remove && rows.length) {
          await sql`DELETE FROM external_agent_credentials WHERE agent_id=${id}`;
          await sql`DELETE FROM external_agents WHERE id=${id}`;
        }
        return rows;
      }
      case "outbound_webhook":
        return remove
          ? sql`DELETE FROM webhook_subscriptions WHERE id=${id} AND xmin::text=${rev} RETURNING id`
          : sql`SELECT id FROM webhook_subscriptions WHERE id=${id} AND xmin::text=${rev} FOR UPDATE`;
      case "access_link":
      case "inbound_webhook":
        return remove
          ? sql`DELETE FROM external_access_grants WHERE id=${id} AND xmin::text=${rev} RETURNING id`
          : sql`SELECT id FROM external_access_grants WHERE id=${id} AND xmin::text=${rev} FOR UPDATE`;
      default:
        return [];
    }
  }
  const [changed] = await change();
  if (!changed) return 409;
  if (kind === "recurring_job") {
    await cancelPendingRunsOnArchiveWith(
      sql as FolderContentQuerySql,
      id,
      {
        code: "JOB_HANDOVER",
        message: "The job was paused during handover.",
      },
      new Date(),
    );
  }
  await sql`UPDATE handover_items SET decision=${input.decision},given_to_user_id=${owner ?? null},
    decided_at=now(),decided_by=${actor} WHERE id=${input.item_id}`;
  await recordChange(sql, {
    channel: "web",
    userId: actor,
    subjectUserId: user,
    itemKind: kind,
    itemId: id,
    action:
      give && (kind === "agent_profile" || kind === "persistent_session")
        ? "agent_owner.hand_over"
        : "handover." + input.decision,
    agentSessionId: kind === "persistent_session" && isUuid(id) ? id : undefined,
    agentOwnerUserId: owner,
    agentProfileId: typeof changed.agent_id === "string" ? changed.agent_id : undefined,
    itemVersion: typeof changed.version === "number" ? changed.version : undefined,
  });
  return 204;
}
