import { discardSessionDeliveryNotificationProjections } from "../control_plane/repositories/session_delivery_notification_projection_repository.js";
import type { SqlClient as DeliverySqlClient } from "../control_plane/control_plane_types.js";
import { randomUUID } from "node:crypto";
import { clearAssignment, decideAssignmentWrite } from "./clear_assignment.js";
import { automaticReservationQuery } from "./card_execution_service.js";
import { patchDecidedCardTx } from "./control_plane/card_patch.js";
import type { CardRow, RepositorySql, SqlClient, FolderActorParams } from "./control_plane/card_types.js";

export type StopAgent = (payload: {
  type: "interrupt_session";
  agentSessionId: string;
  discardQueued: true;
}) => Promise<import("../node/pending_commands.js").NodeCommandResponse>;
const reason = "All agents were detached";

async function targets(sql: RepositorySql, card: CardRow) {
  return detachTargetsQuery(sql, card, automaticReservationQuery(sql, card));
}

export function detachTargetsQuery(sql: RepositorySql, card: CardRow, automatic: string | null | ReturnType<typeof automaticReservationQuery>) {
  return sql<{ id: string; stop: boolean; retry: boolean; persistent: boolean }[]>`
    WITH RECURSIVE persistent_sessions AS NOT MATERIALIZED (
      SELECT session_id FROM sessions
      WHERE (
        SELECT entry #> '{value,enabled}'
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(metadata) = 'array'
          THEN metadata ELSE '[]'::jsonb END) WITH ORDINALITY AS entries(entry, position)
        WHERE entry->>'type' = 'persistent_session'
        ORDER BY position DESC LIMIT 1
      ) = 'true'::jsonb
    ), tree(id) AS (
      SELECT s.session_id FROM sessions s
      WHERE (s.card_id=${card.id} OR (s.card_id IS NULL AND s.session_id=${card.assignee_session_id}))
        AND NOT EXISTS (SELECT 1 FROM persistent_sessions p WHERE p.session_id=s.session_id)
        AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id<>${card.id} AND c.assignee_session_id=s.session_id)
      UNION
      SELECT child.session_id FROM tree JOIN sessions child ON child.caller_session_id=tree.id
      WHERE (child.card_id IS NULL OR child.card_id=${card.id})
        AND NOT EXISTS (SELECT 1 FROM persistent_sessions p WHERE p.session_id=child.session_id)
        AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id<>${card.id} AND c.assignee_session_id=child.session_id)
    ), ids(id) AS (
      SELECT session_id FROM sessions WHERE card_id=${card.id}
      UNION SELECT id FROM tree
      UNION SELECT ${card.assignee_session_id}::text
      UNION SELECT (${automatic})::text
      UNION SELECT session_id FROM card_execution_requests WHERE card_id=${card.id} AND state IN ('pending','failed')
      UNION SELECT session_id FROM card_detached_sessions WHERE card_id=${card.id} AND stop_confirmed_at IS NULL
    )
    SELECT ids.id, d.session_id IS NOT NULL AS retry, p.session_id IS NOT NULL AS persistent,
      s.session_id IS NOT NULL AND p.session_id IS NULL
      AND (s.card_id IS NULL OR s.card_id=${card.id})
      AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id<>${card.id} AND c.assignee_session_id=ids.id) AS stop
    FROM ids LEFT JOIN sessions s ON s.session_id=ids.id
    LEFT JOIN persistent_sessions p ON p.session_id=ids.id
    LEFT JOIN card_detached_sessions d ON d.card_id=${card.id} AND d.session_id=ids.id
    WHERE ids.id IS NOT NULL AND d.stop_confirmed_at IS NULL
      AND (p.session_id IS NULL OR ids.id=${card.assignee_session_id})
      AND (ids.id IS DISTINCT FROM ${card.review_session_id ?? null}::text
           OR ids.id=${card.assignee_session_id} OR d.session_id IS NOT NULL)
    ORDER BY ids.id`;
}

export async function detachSummary(sql: RepositorySql, card: CardRow) {
  return projectDetachSummary(card, await targets(sql, card));
}

export function projectDetachSummary(card: Pick<CardRow, "assignee_kind">, rows: readonly { retry: boolean; stop: boolean }[]) {
  const fresh = rows.filter((r) => !r.retry);
  return {
    attached: fresh.length + Number(card.assignee_kind === "agent" && !fresh.length),
    toStop: fresh.filter((r) => r.stop).length,
    stopUnconfirmed: rows.length - fresh.length,
  };
}

export async function detachAgents(
  db: SqlClient,
  id: string,
  folderId: string,
  actor: FolderActorParams,
  close: (sql: RepositorySql, id: string, reason: string) => Promise<boolean>,
  stop?: StopAgent,
) {
  const retry = new Error("Session membership changed");
  async function commit() {
    return db.begin(async (sql) => {
      const before = (await sql<CardRow[]>`SELECT * FROM cards WHERE id=${id}`)[0];
      if (!before) throw Object.assign(new Error("Card not found"), { statusCode: 404 });
      const ids = (await targets(sql, before)).map((r) => r.id);
      await sql`SELECT session_id FROM sessions WHERE session_id=ANY(${ids}::text[]) ORDER BY session_id FOR NO KEY UPDATE`;
      const card = (await sql<CardRow[]>`SELECT * FROM cards WHERE id=${id} FOR UPDATE`)[0];
      if (!card || card.folder_id !== folderId) throw Object.assign(new Error("Folder changed"), { statusCode: 409 });
      const rows = await targets(sql, card);
      if (rows.length !== ids.length || rows.some((r, i) => r.id !== ids[i])) throw retry;
      const detachable = rows.filter((r) => !r.persistent);
      const fresh = detachable.filter((r) => !r.retry).map((r) => r.id);
      const detachIds = detachable.map((r) => r.id);
      const stops = rows.filter((r) => r.stop).map((r) => r.id);
      if (card.assignee_kind === "agent" || card.assignee_kind === "session") {
        const commands = clearAssignment(
          ["running", "queued", "blocked", "awaiting_verification"].includes(card.status) ? "todo" : null,
        );
        if (card.limit_resume_session_id) commands.unshift({ type: "RELEASE_RESERVATION" });
        await patchDecidedCardTx(sql, card, decideAssignmentWrite(card, commands, new Date()), actor, null);
      }
      const questionChanged = await close(sql, id, reason);
      await sql`UPDATE card_execution_requests SET state='failed',error=${reason},updated_at=now() WHERE card_id=${id} AND state='pending'`;
      await sql`INSERT INTO card_detached_sessions(card_id,session_id,stop_confirmed_at,had_card_membership)
        SELECT ${id},sid,CASE WHEN sid=ANY(${stops}::text[]) THEN NULL ELSE now() END, COALESCE(s.card_id=${id},false)
        FROM unnest(${detachIds}::text[]) sid LEFT JOIN sessions s ON s.session_id=sid
        ON CONFLICT(card_id,session_id) DO UPDATE SET stop_confirmed_at=excluded.stop_confirmed_at`;
      await sql`UPDATE sessions SET card_id=NULL WHERE card_id=${id} AND session_id=ANY(${detachIds}::text[])`;
      const closed = await sql<{ delivery_id: string }[]>`UPDATE session_deliveries SET state='uncertain',aggregate_state='dead_letter',attempt_token=NULL,
        attempt_expires_at=NULL,attempt_count=attempt_count+1,last_error=${reason},dead_letter_reason=${reason},
        dead_lettered_at=now(),updated_at=now() WHERE target_session_id=ANY(${stops}::text[])
        AND aggregate_state NOT IN ('consumed','dead_letter') AND state NOT IN ('consumed','superseded') RETURNING delivery_id`;
      await discardSessionDeliveryNotificationProjections(sql as unknown as DeliverySqlClient, closed.map(row => row.delivery_id), reason);
      await sql`UPDATE soulstream_schedules SET status='cancelled',claim_token=NULL,claimed_until=NULL,updated_at=now()
        WHERE session_id=ANY(${stops}::text[]) AND status IN ('active','dispatching','firing','orphaned')`;
      await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,actor_user_id,payload_json)
        VALUES(${randomUUID()},${folderId},'card',${id},'detach_card_agents','user',${actor.actorUserId},${sql.json({ session_ids: fresh })})`;
      return { fresh, rows, previousStatus: card.status, questionChanged };
    });
  }
  for (;;) {
    const result = await commit().catch((error) => {
      if (error !== retry) throw error;
      return null;
    });
    if (!result) continue;
    await Promise.all(
      result.rows
        .filter((r) => r.stop)
        .map(async (r) => {
          // Reassignment may have cleared this stop since the detach committed.
          const [pending] = await db<{ session_id: string }[]>`SELECT session_id FROM card_detached_sessions
            WHERE card_id=${id} AND session_id=${r.id} AND stop_confirmed_at IS NULL`;
          if (!pending) return;
          const reply = await stop?.({
            type: "interrupt_session",
            agentSessionId: r.id,
            discardQueued: true,
          }).catch(() => null);
          if (reply && reply.status !== "error" && reply.type !== "error" && reply.queueDiscarded === true)
            await db`UPDATE card_detached_sessions d SET stop_confirmed_at=now(),
              stopped_event_id=COALESCE(s.last_event_id,0) FROM sessions s
              WHERE d.card_id=${id} AND d.session_id=${r.id} AND s.session_id=d.session_id AND d.stop_confirmed_at IS NULL`;
        }),
    );
    const pending = await db<
      { session_id: string }[]
    >`SELECT session_id FROM card_detached_sessions WHERE card_id=${id} AND stop_confirmed_at IS NULL ORDER BY session_id`;
    return {
      detached: result.fresh, stopUnconfirmed: pending.map((r) => r.session_id),
      previousStatus: result.previousStatus, questionChanged: result.questionChanged,
    };
  }
}
