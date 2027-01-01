import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { SteeringInvoker } from "./agent_effective_permission.js";
import { SessionResourceAccessError } from "./session_resource_access.js";

export const askPrefix = "ask:";
export const summaryLaunchPrefix = "summary:";

export async function reserveAskRun(sql: SqlClient, id: string, recipient: string, asker?: string) {
  // The launch grants only the recipient's additional restrictions. The separate
  // ask: marker pins the recipient and original asker, in that order, for consent.
  await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
    VALUES ('session',${id},ARRAY[${recipient}::uuid],'{}'),
           ('session',${askPrefix + id},array_remove(ARRAY[${recipient}::uuid,${asker ?? null}::uuid],NULL),'{}')`;
}

export async function isAskRun(sql: SqlClient, id: string) {
  const [row] = await sql`SELECT 1 FROM steering_launch_invokers
    WHERE launch_kind='session' AND launch_id=${askPrefix + id}`;
  return !!row;
}

export async function releaseAskRun(sql: SqlClient, id: string) {
  await sql`DELETE FROM steering_launch_invokers WHERE launch_kind='session'
    AND launch_id IN (${id}, ${askPrefix + id})
    AND NOT EXISTS (SELECT 1 FROM sessions WHERE session_id=${id})`;
}

type SteeringActor = { actorUserId?: string | null; actorSessionId?: string | null };

function attributionDenied(): never {
  throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Authenticated steering sender required", 403);
}

async function resolveSteeringActor(sql: SqlClient, actor: SteeringActor): Promise<SteeringInvoker | null> {
  if (actor.actorSessionId) {
    const [session] = await sql`SELECT session_id FROM sessions WHERE session_id = ${actor.actorSessionId}`;
    return session ? { kind: "session", sessionId: actor.actorSessionId } : null;
  }
  const user = actor.actorUserId;
  if (!user) return null;
  const [row] = await sql<{ id: string }[]>`
    SELECT id FROM users WHERE NOT disabled AND (id::text = ${user} OR email = lower(btrim(${user})) OR id IN (
      SELECT user_id FROM user_email_aliases WHERE email = lower(btrim(${user}))
    ))
    ORDER BY (id::text = ${user}) DESC, (email = lower(btrim(${user}))) DESC LIMIT 1
  `;
  return row ? { kind: "user", userId: row.id } : null;
}

export async function requireMatchingSteeringDeliveryInvoker(sql: SqlClient, deliveryId: string, targetSessionId: string, actor: SteeringActor) {
  const sender = await resolveSteeringActor(sql, actor);
  if (!sender) attributionDenied();
  const [row] = await sql`
    SELECT delivery_id FROM steering_delivery_invokers JOIN session_deliveries USING (delivery_id)
    WHERE delivery_id = ${deliveryId} AND target_session_id = ${targetSessionId} AND ordinal = 0
      AND user_id IS NOT DISTINCT FROM ${sender.kind === "user" ? sender.userId : null}::uuid
      AND sender_session_id IS NOT DISTINCT FROM ${sender.kind === "session" ? sender.sessionId : null}::text
  `;
  if (!row) attributionDenied();
}

export async function captureSteeringLaunchInvokers(
  sql: SqlClient,
  kind: "session" | "card_operation" | "card_request" | "runtime_followup",
  id: string,
  sourceSessionId: string,
  missingRuntimeStart = false,
): Promise<void> {
  await sql`
    WITH active AS (
      SELECT invoker.user_id, invoker.sender_session_id
      FROM steering_active_turns turn
      JOIN sessions source USING (session_id)
      JOIN steering_delivery_scope invoker ON invoker.target_session_id = turn.session_id
        AND invoker.delivery_id = ANY(turn.delivery_ids)
      WHERE turn.session_id = ${sourceSessionId} AND turn.registration_id = source.execution_registration_id AND turn.active
    ), previous AS (
      SELECT user_ids, sender_session_ids FROM steering_launch_invokers
      WHERE launch_kind = 'session' AND launch_id = ${sourceSessionId}
        AND NOT EXISTS (SELECT 1 FROM sessions WHERE session_id=${sourceSessionId} AND pas_kind='team')
    ), history AS (
      SELECT user_ids, sender_session_ids FROM steering_turn_history
      WHERE ${missingRuntimeStart} AND session_id = ${sourceSessionId}
    ), actors AS (
      SELECT user_id, sender_session_id FROM active
      UNION ALL SELECT unnest(user_ids), NULL::text FROM history
      UNION ALL SELECT NULL::uuid, unnest(sender_session_ids) FROM history
      UNION ALL SELECT unnest(user_ids), NULL::text FROM previous
      UNION ALL SELECT NULL::uuid, unnest(sender_session_ids) FROM previous
    )
    INSERT INTO steering_launch_invokers (launch_kind, launch_id, user_ids, sender_session_ids)
    SELECT ${kind}, ${id}, COALESCE(array_agg(DISTINCT user_id) FILTER (WHERE user_id IS NOT NULL), '{}'),
      COALESCE(array_agg(DISTINCT sender_session_id) FILTER (WHERE sender_session_id IS NOT NULL), '{}')
    FROM actors HAVING count(*) > 0
    ON CONFLICT (launch_kind, launch_id) DO UPDATE
      SET user_ids = ARRAY(SELECT DISTINCT unnest(steering_launch_invokers.user_ids || EXCLUDED.user_ids)),
        sender_session_ids = ARRAY(SELECT DISTINCT unnest(steering_launch_invokers.sender_session_ids || EXCLUDED.sender_session_ids))
  `;
}

export async function readSteeringLaunchInvokers(
  sql: SqlClient,
  sessionId: string,
  operationIds: string[],
): Promise<SteeringInvoker[]> {
  const rows = await sql<{ user_ids: string[]; sender_session_ids: string[] }[]>`
    SELECT user_ids, sender_session_ids FROM steering_launch_invokers
    WHERE (launch_kind = 'session' AND launch_id = ${sessionId})
      OR (launch_kind = 'card_request' AND launch_id IN (
        SELECT id FROM card_execution_requests WHERE session_id = ${sessionId} AND mode = 'create'
      ))
      OR (launch_kind = 'card_operation' AND launch_id = ANY(${operationIds}::text[]))
  `;
  return rows.flatMap(row => [
    ...row.user_ids.map(userId => ({ kind: "user" as const, userId })),
    ...row.sender_session_ids.map(sessionId => ({ kind: "session" as const, sessionId })),
  ]);
}

export async function hasSteeringCompletionScope(
  sql: SqlClient,
  sessionId: string,
  terminalRevision: string,
): Promise<boolean> {
  const [row] = await sql<{ scoped: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM steering_launch_invokers
      WHERE (launch_kind = 'session' AND launch_id = ${sessionId})
         OR (launch_kind = 'completion' AND launch_id = ${sessionId + ":" + terminalRevision})
    ) OR (${terminalRevision === ""} AND EXISTS (
      SELECT 1 FROM steering_turn_history WHERE session_id = ${sessionId}
    )) AS scoped
  `;
  return row?.scoped === true;
}

export async function readSteeringDeliveryInvokers(
  sql: SqlClient,
  targetSessionId: string,
  deliveryIds: readonly string[],
): Promise<SteeringInvoker[]> {
  if (deliveryIds.length === 0) return [];
  const rows = await sql<{ user_id: string | null; sender_session_id: string | null }[]>`
    SELECT DISTINCT user_id, sender_session_id FROM steering_delivery_scope
    WHERE target_session_id = ${targetSessionId}
      AND delivery_id = ANY(${[...deliveryIds]}::text[])
    ORDER BY user_id, sender_session_id
  `;
  return rows.flatMap((row): SteeringInvoker[] => row.user_id
    ? [{ kind: "user", userId: row.user_id }]
    : row.sender_session_id ? [{ kind: "session", sessionId: row.sender_session_id }] : []);
}

export async function setSteeringExecutionTurn(
  sql: SqlClient,
  input: { sessionId: string; nodeId: string; registrationId: string; turnId: string; deliveryIds: string[] | null },
): Promise<boolean> {
  return sql.begin(async tx => {
    const [session] = await tx`
      SELECT session_id FROM sessions WHERE session_id = ${input.sessionId} AND node_id = ${input.nodeId}
        AND execution_registration_id = ${input.registrationId} FOR UPDATE
    `;
    if (!session) return false;
    if (input.deliveryIds === null) {
      // End live authorization but retain the completing turn until terminalization or a new turn.
      await tx`
        UPDATE steering_active_turns SET active = FALSE
        WHERE session_id = ${input.sessionId} AND registration_id = ${input.registrationId}
          AND turn_id = ${input.turnId}
      `;
    } else if (input.deliveryIds.length === 0) {
      await tx`
        DELETE FROM steering_active_turns
        WHERE session_id = ${input.sessionId} AND registration_id = ${input.registrationId}
          AND turn_id = ${input.turnId}
      `;
    } else {
      const invokers = await readSteeringDeliveryInvokers(tx as unknown as SqlClient, input.sessionId, input.deliveryIds);
      await tx`
        INSERT INTO steering_turn_history (session_id, turn_id, user_ids, sender_session_ids)
        VALUES (${input.sessionId}, ${input.turnId},
          ${invokers.flatMap(invoker => invoker.kind === "user" ? [invoker.userId] : [])}::uuid[],
          ${invokers.flatMap(invoker => invoker.kind === "session" ? [invoker.sessionId] : [])}::text[])
        ON CONFLICT DO NOTHING
      `;
      await tx`
        INSERT INTO steering_active_turns (session_id, registration_id, turn_id, delivery_ids)
        VALUES (${input.sessionId}, ${input.registrationId}, ${input.turnId}, ${input.deliveryIds}::text[])
        ON CONFLICT (session_id) DO UPDATE SET registration_id = EXCLUDED.registration_id,
          turn_id = EXCLUDED.turn_id, delivery_ids = EXCLUDED.delivery_ids, active = TRUE
      `;
    }
    return true;
  });
}

export async function readSteeringTurnInvokers(sql: SqlClient, sessionId: string, turnId: string): Promise<SteeringInvoker[]> {
  const [turn] = await sql<{ user_ids: string[]; sender_session_ids: string[] }[]>`
    SELECT user_ids, sender_session_ids FROM steering_turn_history
    WHERE session_id = ${sessionId} AND turn_id = ${turnId}
  `;
  if (!turn) attributionDenied();
  return [
    ...turn.user_ids.map(userId => ({ kind: "user" as const, userId })),
    ...turn.sender_session_ids.map(sessionId => ({ kind: "session" as const, sessionId })),
  ];
}

export async function readActiveSteeringInvokers(sql: SqlClient, sessionId: string): Promise<SteeringInvoker[]> {
  const [turn] = await sql<{ delivery_ids: string[] }[]>`
    SELECT turn.delivery_ids FROM steering_active_turns turn
    JOIN sessions s USING (session_id)
    WHERE turn.session_id = ${sessionId} AND turn.registration_id = s.execution_registration_id AND turn.active
  `;
  return turn ? readSteeringDeliveryInvokers(sql, sessionId, turn.delivery_ids) : [];
}

export async function recordSteeringDeliveryInvoker(
  sql: SqlClient,
  deliveryId: string,
  actor: SteeringActor,
  required = false,
  steeringTurnId?: string,
): Promise<void> {
  const sender = await resolveSteeringActor(sql, actor);
  if (!sender) {
    if (required) attributionDenied();
    return;
  }
  if (sender.kind === "session") {
    const sessionId = sender.sessionId;
    await sql`
      INSERT INTO steering_delivery_invokers (delivery_id, sender_session_id)
      VALUES (${deliveryId}, ${sessionId}) ON CONFLICT DO NOTHING
    `;
    const inherited = steeringTurnId
      ? await readSteeringTurnInvokers(sql, sessionId, steeringTurnId)
      : await readActiveSteeringInvokers(sql, sessionId);
    for (const [index, invoker] of inherited.entries()) {
      if (invoker.kind === "session" && invoker.sessionId === sessionId) continue;
      await sql`
        INSERT INTO steering_delivery_invokers (delivery_id, ordinal, user_id, sender_session_id)
        VALUES (${deliveryId}, ${index + 1}, ${invoker.kind === "user" ? invoker.userId : null},
          ${invoker.kind === "session" ? invoker.sessionId : null}) ON CONFLICT DO NOTHING
      `;
    }
    return;
  }
  await sql`
    INSERT INTO steering_delivery_invokers (delivery_id, user_id)
    VALUES (${deliveryId}, ${sender.userId})
    ON CONFLICT DO NOTHING
  `;
}
