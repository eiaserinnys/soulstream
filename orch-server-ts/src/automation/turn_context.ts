import { snapshotContext } from "./actions/support.js";
import { automationContextSchema, type AutomationContext, type RunRow, type Sql } from "./types.js";

export async function resolveSessionTurnAutomationContext(
  sql: Sql,
  sessionId: string,
): Promise<AutomationContext | null> {
  const [table] = await sql<{ present: boolean }[]>`
    SELECT to_regclass('steering_active_turns') IS NOT NULL AS present`;
  if (!table?.present) return null;
  const [turn] = await sql<{ delivery_ids: string[] }[]>`
    SELECT t.delivery_ids FROM steering_active_turns t
    JOIN sessions s ON s.session_id = t.session_id
    WHERE t.session_id = ${sessionId}
      AND t.active = TRUE
      AND s.execution_registration_id IS NOT NULL
      AND t.registration_id = s.execution_registration_id`;
  const deliveryIds = turn?.delivery_ids ?? [];
  if (deliveryIds.length === 0) return null;
  const rows = await sql<RunRow[]>`
    SELECT * FROM automation_runs
    WHERE result_ref->>'deliveryId' = ANY(${sql.array(deliveryIds)}::text[])`;
  let best: { context: AutomationContext; createdAt: number; runId: string } | null = null;
  for (const row of rows) {
    const parsed = automationContextSchema.safeParse(snapshotContext(row));
    if (!parsed.success) continue;
    const createdAt = new Date(row.created_at).getTime();
    if (
      !best ||
      parsed.data.hop > best.context.hop ||
      (parsed.data.hop === best.context.hop &&
        (createdAt > best.createdAt ||
          (createdAt === best.createdAt && row.run_id > best.runId)))
    ) {
      best = { context: parsed.data, createdAt, runId: row.run_id };
    }
  }
  return best?.context ?? null;
}
