import type { AuditEntry } from "../audit/audit_writer.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { isTerminalSessionStatus } from "./session_status.js";
import { resolveAgentEffectivePermission } from "./agent_effective_permission.js";
import { canUseProfile, readProfileUsePolicy, readProfileUseResources } from "./profile_use_policy.js";

type ProfileUseQuery = Parameters<typeof readProfileUseResources>[0];

export type ProfileUseActor = { user: string } | { sessionId: string };

export class ProfileUseDenied extends Error {
  readonly code = "PROFILE_USE_DENIED";
  readonly statusCode = 403;

  constructor(agentId: string) {
    super(`You do not have permission to use agent profile "${agentId}".`);
  }
}

export function createProfileUseAccess(
  db: LiveDbSqlResolver,
  auditRefusal: (entry: AuditEntry) => void,
) {
  async function resolve(actor: ProfileUseActor, transaction?: ProfileUseQuery) {
    const sql = transaction ?? await db.resolveSql();
    if ("sessionId" in actor) {
      const effective = await resolveAgentEffectivePermission(sql, actor.sessionId);
      return { allows: await effective.resolveProfileUse(), agentSessionId: actor.sessionId };
    }
    const [user] = await sql<{ id: string; is_admin: boolean }[]>`
      SELECT id, is_admin FROM users WHERE NOT disabled AND (
        id::text = ${actor.user} OR email = ${actor.user} OR id IN (
          SELECT user_id FROM user_email_aliases WHERE email = ${actor.user}
        )
      ) ORDER BY (id::text = ${actor.user}) DESC LIMIT 1
    `;
    if (!user) return { allows: () => false };
    if (user.is_admin) return { allows: () => true, userId: user.id };
    const resources = await readProfileUseResources(sql);
    const policy = await readProfileUsePolicy(sql, resources, { kind: "user", id: user.id });
    return {
      allows: (agentId: string) => canUseProfile([{ admin: false, policy }], agentId),
      userId: user.id,
    };
  }

  async function require(actor: ProfileUseActor, agentId: string, channel: AuditEntry["channel"], transaction?: ProfileUseQuery) {
    const { allows, userId, agentSessionId } = await resolve(actor, transaction);
    if (allows(agentId)) return;
    auditRefusal({
      action: "agent_profile.use", channel, userId, agentSessionId,
      itemKind: "agent_profile", itemId: agentId, reason: "profile_use_denied",
    });
    throw new ProfileUseDenied(agentId);
  }

  return {
    resolve,
    require,
    async requireResume(
      sessionId: string,
      authorize: (agentId: string) => Promise<void> = agentId => require({ sessionId }, agentId, "system"),
    ) {
      const sql = await db.resolveSql();
      const [session] = await sql<{ agent_id: string | null; status: string }[]>`
        SELECT agent_id, status FROM sessions WHERE session_id = ${sessionId}
      `;
      if (session?.agent_id && isTerminalSessionStatus(session.status)) await authorize(session.agent_id);
    },
  };
}

export type ProfileUseAccess = ReturnType<typeof createProfileUseAccess>;
