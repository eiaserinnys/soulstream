import { isRecord } from "@soulstream/wire-schema/json-record";
import type { DashboardAccess, DashboardUserRepository } from "../runtime/live_dashboard_access_provider.js";

export type SessionOwner = {
  team?: boolean;
  summaryRun?: boolean;
  ownerEmail: string;
  callerInfo: Record<string, unknown>;
  access?: DashboardAccess;
  agentProfileId?: string | null;
  agentOwnerUserId?: string | null;
  invokerChain?: {sessionId: string; userId?: string}[];
  scopedSteering?: boolean;
};
export type SessionOwnerResolver = (sessionId: string, deliveryIds?: readonly string[]) => Promise<SessionOwner | null>;
export function createSessionOwnerResolver(options: {
  findOwnerEmail?: (userId: string) => Promise<string | null>;
  getSession(id: string): Promise<Record<string, unknown> | null>;
  findUserByEmail: DashboardUserRepository["findUserByEmail"];
  resolveOwnerAlias?: (email: string) => Promise<string | null>;
  findExternalAgent(id: string): Promise<{ id: string; ownerEmail: string } | null>;
  findCardExecutionUser?: (sessionId: string) => Promise<string | null>;
}): SessionOwnerResolver {
  return async sessionId => {
    const visited = new Set<string>();
    async function resolve(id: string): Promise<SessionOwner | null> {
      if (visited.has(id)) return null;
      visited.add(id);
      const session = await options.getSession(id);
      if (!session || session.pas_kind === "team") return null;
      if (typeof session.created_by_user_id === "string" && options.findOwnerEmail) {
        const email = await options.findOwnerEmail(session.created_by_user_id);
        return email ? {ownerEmail:email,callerInfo:{source:"browser",email}} : null;
      }
      const metadata = session.metadata;
      const callers = Array.isArray(metadata)
        ? metadata.filter(isRecord).filter(e => e.type === "caller_info").map(e => e.value)
        : isRecord(metadata) ? [metadata.caller_info ?? metadata.callerInfo] : [];
      for (const caller of callers.reverse()) {
        if (!isRecord(caller) || typeof caller.email !== "string") continue;
        const email = caller.email.trim().toLowerCase();
        if (!email) continue;
        const canonicalEmail = await options.resolveOwnerAlias?.(email) ?? email;
        const externalId = caller.external_agent_id ?? (caller.source === "external-llm" ? caller.agent_id : undefined);
        if (externalId !== undefined) {
          if (typeof externalId !== "string") continue;
          const agent = await options.findExternalAgent(externalId);
          if (!agent || agent.ownerEmail !== canonicalEmail) continue;
        } else if (!["browser", "soul-app", "slack", "agent", "system"].includes(String(caller.source))) continue;
        const user = await options.findUserByEmail(canonicalEmail);
        if (user) return { ownerEmail: user.email, callerInfo: { ...caller, email: user.email } };
      }
      const executionEmail = await options.findCardExecutionUser?.(id);
      if (executionEmail) {
        const canonicalEmail = await options.resolveOwnerAlias?.(executionEmail) ?? executionEmail;
        const user = await options.findUserByEmail(canonicalEmail);
        if (user) return { ownerEmail: user.email, callerInfo: { source: "browser", email: user.email } };
      }
      for (const relation of [session.caller_session_id, session.predecessor_session_id]) {
        if (typeof relation === "string" && relation) {
          const owner = await resolve(relation);
          if (owner) return owner;
        }
      }
      return null;
    }
    return resolve(sessionId);
  };
}

/** Sender labels/agent user_id belong to the current sender, not the owning human. */
export function withVerifiedSessionOwner(caller: Record<string, unknown> | undefined, owner: SessionOwner | null) {
  const { email: _unverifiedEmail, external_agent_id: _unverifiedExternalAgent, ...sender } = caller ?? {};
  if (!owner?.ownerEmail) return caller ? sender : undefined;
  return { ...(caller ? sender : owner.callerInfo), email: owner.ownerEmail,
    ...(typeof owner.callerInfo.external_agent_id === "string" ? { external_agent_id: owner.callerInfo.external_agent_id } : {}) };
}
