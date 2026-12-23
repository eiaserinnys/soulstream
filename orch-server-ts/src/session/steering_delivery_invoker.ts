import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { SteeringInvoker } from "./agent_effective_permission.js";

export async function readSteeringDeliveryInvokers(
  sql: SqlClient,
  targetSessionId: string,
  deliveryIds: readonly string[],
): Promise<SteeringInvoker[]> {
  if (deliveryIds.length === 0) return [];
  const rows = await sql<{ user_id: string | null; sender_session_id: string | null }[]>`
    SELECT invoker.user_id, invoker.sender_session_id
    FROM steering_delivery_invokers invoker
    JOIN session_deliveries delivery USING (delivery_id)
    WHERE delivery.target_session_id = ${targetSessionId}
      AND invoker.delivery_id = ANY(${[...deliveryIds]}::text[])
    ORDER BY delivery.enqueue_sequence, invoker.ordinal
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
      await tx`
        DELETE FROM steering_active_turns
        WHERE session_id = ${input.sessionId} AND registration_id = ${input.registrationId}
          AND turn_id = ${input.turnId}
      `;
    } else {
      await tx`
        INSERT INTO steering_active_turns (session_id, registration_id, turn_id, delivery_ids)
        VALUES (${input.sessionId}, ${input.registrationId}, ${input.turnId}, ${input.deliveryIds}::text[])
        ON CONFLICT (session_id) DO UPDATE SET registration_id = EXCLUDED.registration_id,
          turn_id = EXCLUDED.turn_id, delivery_ids = EXCLUDED.delivery_ids
      `;
    }
    return true;
  });
}

export async function readActiveSteeringInvokers(sql: SqlClient, sessionId: string): Promise<SteeringInvoker[]> {
  const [turn] = await sql<{ delivery_ids: string[] }[]>`
    SELECT turn.delivery_ids FROM steering_active_turns turn
    JOIN sessions s USING (session_id)
    WHERE turn.session_id = ${sessionId} AND turn.registration_id = s.execution_registration_id
  `;
  return turn ? readSteeringDeliveryInvokers(sql, sessionId, turn.delivery_ids) : [];
}

export async function recordSteeringDeliveryInvoker(
  sql: SqlClient,
  deliveryId: string,
  actor: { actorUserId?: string | null; actorSessionId?: string | null },
): Promise<void> {
  const sessionId = actor.actorSessionId;
  if (sessionId) {
    await sql`
      INSERT INTO steering_delivery_invokers (delivery_id, sender_session_id)
      VALUES (${deliveryId}, ${sessionId}) ON CONFLICT DO NOTHING
    `;
    await sql`
      INSERT INTO steering_delivery_invokers (delivery_id, ordinal, user_id, sender_session_id)
      SELECT ${deliveryId}, row_number() OVER (ORDER BY inherited.user_id, inherited.sender_session_id)::integer,
        inherited.user_id, inherited.sender_session_id
      FROM (
        SELECT DISTINCT invoker.user_id, invoker.sender_session_id
        FROM steering_active_turns turn
        JOIN sessions session USING (session_id)
        JOIN session_deliveries delivery ON delivery.target_session_id = turn.session_id
          AND delivery.delivery_id = ANY(turn.delivery_ids)
        JOIN steering_delivery_invokers invoker USING (delivery_id)
        WHERE turn.session_id = ${sessionId} AND turn.registration_id = session.execution_registration_id
          AND invoker.sender_session_id IS DISTINCT FROM ${sessionId}
      ) inherited ON CONFLICT DO NOTHING
    `;
    return;
  }
  const user = actor.actorUserId;
  if (!user) return;
  await sql`
    INSERT INTO steering_delivery_invokers (delivery_id, user_id)
    SELECT ${deliveryId}, id FROM users
    WHERE id::text = ${user} OR email = lower(btrim(${user})) OR id IN (
      SELECT user_id FROM user_email_aliases WHERE email = lower(btrim(${user}))
    )
    ORDER BY (id::text = ${user}) DESC, (email = lower(btrim(${user}))) DESC
    LIMIT 1
    ON CONFLICT DO NOTHING
  `;
}
