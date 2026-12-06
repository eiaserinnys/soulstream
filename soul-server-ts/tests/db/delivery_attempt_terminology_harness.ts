import type postgres from "postgres";

export async function readAttemptColumnShape(
  sql: ReturnType<typeof postgres>,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  return await sql<Array<Record<string, unknown>>>`
    SELECT table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = ${schema}
      AND (
        (table_name = 'session_deliveries'
          AND column_name IN ('attempt_token', 'attempt_expires_at'))
        OR (table_name = 'session_delivery_notification_outbox'
          AND column_name IN ('attempt_token', 'attempt_expires_at'))
        OR (table_name = 'session_delivery_attempts'
          AND column_name = 'attempt_token')
      )
    ORDER BY table_name, column_name
  `;
}

export async function readFunctionBodies(
  sql: ReturnType<typeof postgres>,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  return await sql<Array<Record<string, unknown>>>`
    SELECT routine_name, routine_definition
    FROM information_schema.routines
    WHERE routine_schema = ${schema}
      AND routine_name IN (
        'session_record_execution_registration',
        'session_apply_running_transition',
        'session_discard_notification_projection_on_consumed'
      )
    ORDER BY routine_name
  `;
}

export async function readSupersededDelivery(
  sql: ReturnType<typeof postgres>,
): Promise<Record<string, unknown>> {
  const [delivery] = await sql<Array<Record<string, unknown>>>`
    SELECT aggregate_state, attempt_token, attempt_expires_at
    FROM session_deliveries
    WHERE delivery_id = 'delivery-1'
  `;
  return delivery!;
}
