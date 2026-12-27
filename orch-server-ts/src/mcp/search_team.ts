import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import { teamSearch, type SearchDependencies } from "../search/team_search.js";
import type { Identity } from "../search/team_atom.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { EXTERNAL_DELIVERY_SOURCES, singleRunPerson } from "../session/single_run_person.js";
import type { McpToolHandler } from "./types.js";

async function identify({ sql }: SearchDependencies, session: string): Promise<Identity> {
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
  const id = singleRunPerson((await resolveAgentEffectivePermission(sql, session)).runPeople);
  if (!id) return { reason: "shared_run" };
  const [row] = await sql`SELECT folder_id FROM sessions WHERE session_id=${session}`;
  if (!row) return { reason: "shared_run" };
  const others = await sql<
    { id: string }[]
  >`SELECT id FROM users WHERE NOT disabled AND NOT is_admin AND id<>${id}`;
  for (const user of others) {
    if ((await readFolderPolicy(sql, user.id)).allows(row.folder_id, "view"))
      return { reason: "shared_folder" };
  }
  return { id };
}

export const searchTeam: McpToolHandler = async (options, args, context) => {
  const deps = options.teamSearch;
  const session = context.callerSessionId;
  const provider = options.sessions?.cogito?.accessProvider;
  if (!deps || !session || !provider || context.principal !== "internal" || context.systemCaller)
    return errorResult("Team search requires an agent session");
  const deadline = Date.now() + 14000;
  const timeout = AbortSignal.timeout(14000);
  const signal = context.signal ? AbortSignal.any([timeout, context.signal]) : timeout;
  const access = await provider.resolveAccess(SERVICE_CALLER);
  return jsonResult(
    await teamSearch(
      deps,
      access,
      !access.restricted,
      String(args.query).trim(),
      Number(args.limit ?? 10),
      signal,
      deadline,
      () => identify(deps, session),
      session,
    ),
  );
};
