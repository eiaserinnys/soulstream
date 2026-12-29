import type { SqlClient } from "../control_plane_types.js";

export type SessionDeliveryAttemptOutcome = "accepted" | "retryable" | "rejected";

/** Appends one immutable admission verdict while the caller holds the delivery row lock. */
export async function appendSessionDeliveryAttempt(
  sql: SqlClient,
  input: {
    deliveryId: string;
    outcome: SessionDeliveryAttemptOutcome;
    reason: string;
    attemptToken?: string | null;
  },
): Promise<void> {
  await sql`
    INSERT INTO session_delivery_attempts (
      delivery_id, attempt_number, attempt_token, payload_hash, outcome, reason
    )
    SELECT delivery.delivery_id,
      COALESCE((
        SELECT MAX(attempt.attempt_number) + 1
        FROM session_delivery_attempts AS attempt
        WHERE attempt.delivery_id = delivery.delivery_id
      ), 1),
      COALESCE(${input.attemptToken ?? null}, delivery.attempt_token),
      delivery.payload_hash,
      ${input.outcome},
      ${input.reason}
    FROM session_deliveries AS delivery
    WHERE delivery.delivery_id = ${input.deliveryId}
  `;
}

/** The caller holds the delivery locks and supplies one verdict per delivery. */
export async function appendSessionDeliveryAttempts(
  sql: SqlClient,
  attempts: Array<{ id: string; token?: string | null; outcome: SessionDeliveryAttemptOutcome; reason: string }>,
): Promise<void> {
  if (!attempts.length) return;
  await sql`
    INSERT INTO session_delivery_attempts
      (delivery_id, attempt_number, attempt_token, payload_hash, outcome, reason)
    SELECT d.delivery_id, COALESCE((SELECT MAX(a.attempt_number) + 1
      FROM session_delivery_attempts a WHERE a.delivery_id = d.delivery_id), 1),
      COALESCE(v.token, d.attempt_token), d.payload_hash, v.outcome, v.reason
    FROM jsonb_to_recordset(${sql.json(attempts)}::jsonb)
      AS v(id text, token text, outcome text, reason text)
    JOIN session_deliveries d ON d.delivery_id = v.id
  `;
}
