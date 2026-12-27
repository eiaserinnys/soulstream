import { isRecord } from "@soulstream/wire-schema/json-record";
import { readPersistentEnabled } from "@soulstream/wire-schema/persistent-session-settings";
import { readFolderPolicy } from "../board/folder_policy.js";
import type { NotificationAccess } from "../notifications/notification_dispatcher.js";
import { cardLaunchJoins, launchParentId } from "../session/agent_effective_permission.js";
import { effectiveSessionPerson } from "../session/effective_session_person.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { CardRow } from "./control_plane/card_types.js";
import type { DashboardUserRepository } from "../runtime/live_dashboard_access_provider.js";
import type { SessionOwnerResolver } from "../session/session_owner.js";

type CardCreatorActor = { actor_session_id: string | null; actor_user_id: string | null; direct_team: boolean; original_caller_email: string | null };

/**
 * 카드의 소유 사용자를 정한다. 카드를 만든 세션/사용자의 소유 사용자를
 * `카드를 만든 작업 기록 → 세션 소유자` 순서로 푼다. 카드 질문 휴대폰 알림의 수신자를 이 정본으로 정하고,
 * 자동 배정의 발신자 정보도 같은 정본을 쓴다.
 */
export async function resolveCardOwnerEmail(cardId: string, deps: {
  cardCreatorActor: (cardId: string) => Promise<CardCreatorActor | null>;
  findUserByEmail: DashboardUserRepository["findUserByEmail"];
  resolveSessionOwner: SessionOwnerResolver;
}): Promise<string | null> {
  const creator = await deps.cardCreatorActor(cardId);
  if (creator?.actor_user_id) {
    const user = await deps.findUserByEmail(creator.actor_user_id);
    return user?.email ?? null;
  }
  // A direct team PAS has no permanent human owner. Its creation audit
  // records who was controlling it when the card was created.
  if (creator?.direct_team) return creator.original_caller_email;
  if (creator?.actor_session_id) {
    return (await deps.resolveSessionOwner(creator.actor_session_id))?.ownerEmail ?? null;
  }
  return null;
}

type NotificationCard = Pick<CardRow, "id" | "assignee_user_id" | "assignee_session_id">;

function legacyHumanCaller(metadata: unknown): string | null {
  const caller = Array.isArray(metadata)
    ? metadata.slice().reverse().find(entry => isRecord(entry) && entry.type === "caller_info")?.value
    : isRecord(metadata) ? metadata.caller_info ?? metadata.callerInfo : null;
  if (!isRecord(caller) || caller.external_agent_id != null) return null;
  return (caller.source === "browser" || caller.source === "soul-app" || caller.source === "slack")
    && typeof caller.email === "string" ? caller.email : null;
}

export function cardNotificationRecipients(
  resolveSql: () => Promise<LivePostgresSql>,
  { cardCreatorActor }: Pick<Parameters<typeof resolveCardOwnerEmail>[1], "cardCreatorActor">,
) {
  const userEmail = async (id: string): Promise<string | null> => {
    const sql = await resolveSql();
    const email = id.trim().toLowerCase();
    const [row] = await sql`
      SELECT email FROM users WHERE NOT disabled AND (
        id::text = ${id} OR lower(btrim(email)) = ${email}
        OR id IN (SELECT user_id FROM user_email_aliases WHERE lower(btrim(email)) = ${email})
      )
    `;
    return typeof row?.email === "string" ? row.email : null;
  };
  const singleUserEmail = async () => {
    const sql = await resolveSql();
    const users = await sql`SELECT email FROM users WHERE NOT disabled LIMIT 2`;
    return users.length === 1 && typeof users[0]?.email === "string" ? users[0].email : null;
  };
  async function sessionEmail(sessionId: string): Promise<string | null> {
    const sql = await resolveSql();
    const seen = new Set<string>();
    let id: string | null = sessionId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const [row]: { requester: string | null; job_owner: string | null; parent: string | null; starter: string | null; legacy_owner: string | null; metadata: unknown }[] = await sql`
        SELECT COALESCE(c.actor_user_id::text, CASE WHEN c.id IS NULL THEN q.actor_user_id::text END) AS requester,
          job.owner_user_id::text AS job_owner, ${launchParentId(sql)} AS parent,
          CASE WHEN s.pas_kind IS DISTINCT FROM 'team' THEN s.metadata END AS metadata,
          CASE WHEN s.pas_kind IS NULL
            THEN NULLIF(s.agent_owner_user_id, fallback.admin_id) END AS legacy_owner,
          CASE WHEN s.pas_kind IS DISTINCT FROM 'team'
            THEN COALESCE(
              CASE WHEN ${effectiveSessionPerson(sql)} IS DISTINCT FROM s.created_by_user_id
                THEN ${effectiveSessionPerson(sql)} END,
              s.registered_starter_user_id,
              -- 020 recovered the creator from caller evidence. 034 assigned the first
              -- admin to existing persistent sessions, so neither default proves ownership.
              NULLIF(s.created_by_user_id, fallback.admin_id),
              CASE WHEN s.pas_kind IN ('main', 'extra')
                THEN NULLIF(s.agent_owner_user_id, fallback.admin_id) END
            )::text END AS starter
        FROM sessions s
        CROSS JOIN (SELECT creation_owner(NULL, NULL) AS admin_id) fallback
        ${cardLaunchJoins(sql)}
        LEFT JOIN LATERAL (
          SELECT j.owner_user_id FROM recurring_job_runs r JOIN recurring_jobs j ON j.job_id = r.job_id
          WHERE r.session_id = s.session_id ORDER BY r.created_at DESC, r.run_id DESC LIMIT 1
        ) job ON true
        WHERE s.session_id = ${id}
      `;
      if (!row) return null;
      const legacyOwner = row.legacy_owner && readPersistentEnabled(row.metadata) ? row.legacy_owner : null;
      const starter = row.starter ?? legacyOwner ?? legacyHumanCaller(row.metadata);
      for (const candidate of [row.requester, row.job_owner, row.parent ? null : starter]) {
        if (!candidate) continue;
        const email = await userEmail(candidate);
        if (email) return email;
      }
      id = row.parent;
    }
    return null;
  }
  async function resolveRecipient(card: NotificationCard) {
    const assigned = card.assignee_user_id && await userEmail(card.assignee_user_id);
    if (assigned) return assigned;
    const creator = await cardCreatorActor(card.id);
    for (const candidate of [creator?.actor_user_id, creator?.original_caller_email]) {
      if (!candidate) continue;
      const email = await userEmail(candidate);
      if (email) return email;
    }
    return (creator?.actor_session_id ? await sessionEmail(creator.actor_session_id) : null)
      ?? (card.assignee_session_id ? await sessionEmail(card.assignee_session_id) : null)
      ?? singleUserEmail();
  }
  async function resolveSession(sessionId: string, terminationEventId?: number) {
    const sql = await resolveSql();
    // Terminal commits clear the registration. Only the snapshot for this event can identify its caller.
    const invokers = terminationEventId === undefined
      ? sql`SELECT h.user_ids, h.sender_session_ids
          FROM steering_active_turns t JOIN steering_turn_history h USING (session_id, turn_id)
          WHERE t.session_id = s.session_id AND t.active AND t.registration_id = s.execution_registration_id`
      : sql`SELECT user_ids, sender_session_ids FROM steering_launch_invokers
          WHERE launch_kind = 'completion' AND launch_id = ${sessionId + ":" + terminationEventId}`;
    const [session] = await sql<{ caller_session_id: string | null; card_id: string | null; team: boolean; turn_email: string | null }[]>`
      SELECT s.caller_session_id, s.card_id, s.pas_kind = 'team' AS team, u.email AS turn_email
      FROM sessions s
      LEFT JOIN LATERAL (${invokers}) h ON s.pas_kind = 'team'
      LEFT JOIN users u ON cardinality(h.user_ids) = 1 AND cardinality(h.sender_session_ids) = 0
        AND u.id = h.user_ids[1] AND NOT u.disabled
      WHERE s.session_id = ${sessionId}
    `;
    if (!session) return null;
    const [card] = await sql<(NotificationCard & { ownsFailure: boolean; folder_id: string })[]>`
      SELECT id, assignee_user_id, assignee_session_id, folder_id,
        (assignee_session_id IS NOT DISTINCT FROM ${sessionId} AND status IN ('running', 'blocked')) AS "ownsFailure"
      FROM cards WHERE NOT archived AND (id = ${session.card_id} OR assignee_session_id = ${sessionId})
      ORDER BY (assignee_session_id IS NOT DISTINCT FROM ${sessionId}) DESC LIMIT 1
    `;
    // Team sessions have no permanent human owner. Never reuse a previous turn’s caller.
    const email = card ? await resolveRecipient(card)
      : session.team ? session.turn_email : await sessionEmail(sessionId) ?? await singleUserEmail();
    return { email, cardId: card?.id, folderId: card?.folder_id, ownsFailure: card?.ownsFailure ?? false,
      child: !!session.caller_session_id };
  }
  // Recheck current placement at send time, including both folders for a linked session.
  const canRead: NotificationAccess = async (email, refs) => {
    const sql = await resolveSql();
    const [row] = await sql<{
      id: string; is_admin: boolean; card_folder: string | null; session_folder: string | null;
    }[]>`
      SELECT u.id, u.is_admin, c.folder_id AS card_folder, s.folder_id AS session_folder
      FROM users u
      LEFT JOIN cards c ON c.id = ${refs.cardId ?? null}
      LEFT JOIN sessions s ON s.session_id = ${refs.sessionId ?? null}
      WHERE lower(btrim(u.email)) = ${email} AND NOT u.disabled
        AND (${!refs.cardId} OR c.id IS NOT NULL)
        AND (${!refs.sessionId} OR s.session_id IS NOT NULL)
    `;
    if (!row) return false;
    if (row.is_admin) return true;
    const policy = await readFolderPolicy(sql, row.id);
    return [refs.folderId, row.card_folder, row.session_folder].every(id => !id || policy.allows(id, "view"));
  };
  return { userEmail, resolveRecipient, resolveSession, canRead };
}
