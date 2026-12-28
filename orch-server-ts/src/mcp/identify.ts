import { readSteeringDeliveryInvokers } from "../session/steering_delivery_invoker.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import type { SearchDependencies } from "../search/team_search.js";
import type { Identity } from "../search/team_atom.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { EXTERNAL_DELIVERY_SOURCES, singleRunPerson } from "../session/single_run_person.js";

export async function identify(
  { sql }: SearchDependencies,
  session: string,
  delivery?: string | null,
): Promise<Identity> {
  if (delivery !== undefined && !delivery) return { reason: "shared_run" };
  const invokers = delivery ? await readSteeringDeliveryInvokers(sql, session, [delivery]) : [];
  if (delivery) {
    const [trusted] = await sql`SELECT 1 FROM session_deliveries WHERE delivery_id=${delivery}
      AND NOT (source = ANY(${EXTERNAL_DELIVERY_SOURCES}::text[]))`;
    if (!trusted || !invokers.length) return { reason: "shared_run" };
  }
  const [untrustedTurn] = await sql`
    SELECT 1 FROM steering_active_turns turn
    JOIN sessions s USING (session_id)
    CROSS JOIN LATERAL unnest(turn.delivery_ids) AS delivery(id)
    WHERE turn.session_id = ${session}
      AND turn.registration_id = s.execution_registration_id AND turn.active
      AND (
        NOT EXISTS (
          SELECT 1 FROM steering_delivery_scope scope
          WHERE scope.target_session_id = s.session_id AND scope.delivery_id = delivery.id
        ) OR EXISTS (
          SELECT 1 FROM session_deliveries input
          WHERE input.delivery_id = delivery.id AND input.source = ANY(${EXTERNAL_DELIVERY_SOURCES}::text[])
        )
      )
    LIMIT 1
  `;
  if (untrustedTurn) return { reason: "shared_run" };
  const id = singleRunPerson((await resolveAgentEffectivePermission(sql, session, undefined, invokers)).runPeople);
  if (!id) return { reason: "shared_run" };
  const [row] = await sql`SELECT folder_id FROM sessions WHERE session_id=${session}`;
  if (!row) return { reason: "shared_run" };
  const others = await sql<{ id: string }[]>`SELECT id FROM users WHERE NOT disabled AND NOT is_admin AND id<>${id}`;
  for (const user of others) {
    if ((await readFolderPolicy(sql, user.id)).allows(row.folder_id, "view")) return { reason: "shared_folder" };
  }
  return { id };
}
