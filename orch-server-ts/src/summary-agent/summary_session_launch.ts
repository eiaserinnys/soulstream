import { SERVICE_CALLER } from "../auth/service_caller.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { executeCreateSessionRoute, type SessionCommandRouteOptions } from "../session/session_command_routes.js";
import { waitForSummaryTerminal, type SummaryLaunch } from "./summary_invocation.js";

export async function launchSummarySession(
  sql: SqlClient,
  options: SessionCommandRouteOptions,
  logger: Parameters<typeof executeCreateSessionRoute>[3],
  launch: SummaryLaunch,
) {
  const [home] = await sql<{ id: string }[]>`
    SELECT f.id FROM folders f JOIN users u ON u.id = f.home_user_id
    WHERE f.kind = 'home' AND u.email = ${launch.ownerEmail} AND NOT u.disabled
  `;
  const started = await executeCreateSessionRoute(options, SERVICE_CALLER, {
    profile: launch.agentId,
    folderId: home?.id,
    prompt: launch.prompt,
    notify_completion: false,
    caller_info: { source: "system", email: launch.ownerEmail },
  }, logger, launch.sessionId, launch.actor, undefined, home?.id);
  if (started.status !== 201) {
    return { status: "failed" as const, raw: null, creationRejected: started.creationRejected === true };
  }
  return waitForSummaryTerminal(sql, launch.sessionId);
}
