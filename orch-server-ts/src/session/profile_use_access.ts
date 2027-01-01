import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import type { AuditEntry } from "../audit/audit_writer.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { isTerminalSessionStatus } from "./session_status.js";
import { resolveAgentEffectivePermission } from "./agent_effective_permission.js";
import { canUseProfile, readProfileUsePolicy, readProfileUseResources } from "./profile_use_policy.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { isAskRun, readSteeringDeliveryInvokers } from "./steering_delivery_invoker.js";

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
      return { allows: await effective.resolveProfileUse(), agentSessionId: actor.sessionId, invokerChain: effective.invokerChain };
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

  // Only a completion may resume the original asker with its own profile.
  // A new launch (even with the same source and profile) always goes through require.
  async function authorizeAskReply(source: string, target: string, agentId: string, channel: AuditEntry["channel"]) {
    const sql = await db.resolveSql();
    if (!await isAskRun(sql as unknown as SqlClient, source)) return false;
    const [match] = await sql`SELECT 1 FROM sessions child
      JOIN sessions asker ON asker.session_id=child.caller_session_id
      WHERE child.session_id=${source} AND asker.session_id=${target} AND asker.agent_id=${agentId}`;
    if (!match) return false;
    await require({ sessionId: target }, agentId, channel);
    return true;
  }

  async function requireResume(
    sessionId: string,
    authorize: (agentId: string) => Promise<void> = agentId => require({ sessionId }, agentId, "system"),
  ) {
    const sql = await db.resolveSql();
    const [session] = await sql<{ agent_id: string | null; status: string }[]>`
      SELECT agent_id, status FROM sessions WHERE session_id = ${sessionId}
    `;
    if (session?.agent_id && isTerminalSessionStatus(session.status)) await authorize(session.agent_id);
  }

  return {
    resolve,
    require,
    requireResume,
    async requireCompletion(source: string, target: string, agentId: string) {
      if (!await authorizeAskReply(source, target, agentId, "mcp")) {
        await require({ sessionId: source }, agentId, "mcp");
      }
    },
    async requireDeliveryResume(
      row: Pick<SessionDeliveryRow, "delivery_id" | "source_session_id"> & Partial<Pick<SessionDeliveryRow, "source" | "intent">>,
      sessionId: string,
    ) {
      await requireResume(sessionId, async agentId => {
        let actor: ProfileUseActor = { sessionId: row.source_session_id ?? sessionId };
        if (row.source_session_id) {
          if (row.intent === "completion_notification" &&
              await authorizeAskReply(row.source_session_id, sessionId, agentId, "system")) return;
          const sql = await db.resolveSql();
          const invokers = await readSteeringDeliveryInvokers(sql as unknown as SqlClient, sessionId, [row.delivery_id]);
          if (invokers.length) {
            const effective = await resolveAgentEffectivePermission(sql, row.source_session_id, undefined, invokers);
            if (!(await effective.resolveProfileUse())(agentId)) {
              auditRefusal({ action: "agent_profile.use", channel: "system", agentSessionId: row.source_session_id,
                invokerChain: effective.invokerChain, itemKind: "agent_profile", itemId: agentId, reason: "profile_use_denied" });
              throw new ProfileUseDenied(agentId);
            }
            return;
          }
        }
        if (!row.source_session_id) {
          const sql = await db.resolveSql();
          // The server writes acceptance in the same transaction as registration.
          const [accepted] = await sql<{ user_id: string | null; agent_session_id: string | null }[]>`
            SELECT user_id, agent_session_id FROM audit_entries
            WHERE action = 'session.steer.accepted' AND request_id = ${"delivery:" + row.delivery_id}
              AND item_kind = 'session' AND item_id = ${sessionId}
            ORDER BY occurred_at DESC, id DESC LIMIT 1
          `;
          if (accepted?.agent_session_id) actor = { sessionId: accepted.agent_session_id };
          else if (accepted?.user_id) actor = { user: accepted.user_id };
          else if (row.source === "external_mcp") actor = { user: "" };
          else if (row.source === "external") {
            // External input registers its delivery and authenticated grant receipt together.
            const [receipt] = await sql<{ owner_email: string }[]>`
              SELECT grants.owner_email FROM external_input_receipts receipt
              JOIN external_access_grants grants ON grants.id = receipt.grant_id
              WHERE receipt.delivery_id = ${row.delivery_id} AND receipt.target_session_id = ${sessionId}
            `;
            actor = { user: receipt?.owner_email ?? "" };
          }
        }
        await require(actor, agentId, "system");
      });
    },
  };
}

export type ProfileUseAccess = ReturnType<typeof createProfileUseAccess>;
