import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { SessionReadRepository } from "../control_plane/repositories/session_read_repository.js";
import { resolveAgentEffectivePermission } from "./agent_effective_permission.js";
import { ProfileUseDenied, type ProfileUseAccess } from "./profile_use_access.js";
import { SessionResourceAccessError } from "./session_resource_access.js";
import { readSteeringTurnInvokers } from "./steering_delivery_invoker.js";
import { requireTurn } from "./turn_access.js";

export type WorkerSteeringSender = { sessionId: string; turnId?: string };

export async function authorizeWorkerAgentSteering(options: {
  sql: Parameters<typeof resolveAgentEffectivePermission>[0];
  sessions: Pick<SessionReadRepository, "getSession" | "getSessionCallerChain">;
  profileUse?: Pick<ProfileUseAccess, "requireResume">;
}, nodeId: string, targetId: string, caller: Record<string, unknown>): Promise<WorkerSteeringSender> {
  const sessionId = caller.caller_session_id;
  const turnId = caller.steering_turn_id;
  if (typeof sessionId !== "string" || !sessionId || (await options.sessions.getSession(sessionId))?.node_id !== nodeId
      || (turnId !== undefined && (typeof turnId !== "string" || !turnId))) {
    throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Authenticated steering sender required", 403);
  }
  const historical = turnId ? await readSteeringTurnInvokers(options.sql as unknown as SqlClient, sessionId, turnId) : [];
  const effective = await resolveAgentEffectivePermission(options.sql, sessionId, undefined, historical);
  if (!effective.teamLaunch && !effective.ownerEmail) throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Session owner required", 403);
  await requireTurn(effective.access, options.sessions, targetId, sessionId, true);
  await options.profileUse?.requireResume(targetId, async agentId => {
    if (!(await effective.resolveProfileUse())(agentId)) throw new ProfileUseDenied(agentId);
  });
  return { sessionId, ...(turnId ? { turnId } : {}) };
}
