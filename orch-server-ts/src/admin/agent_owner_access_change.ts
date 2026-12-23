import { randomUUID } from "node:crypto";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { OwnerAccessStopReason } from "@soulstream/wire-schema/session-stop";
import { recordChange } from "../audit/audit_writer.js";
import { levels, readFolderPolicy } from "../board/folder_policy.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { executeInterruptCommand, executeInterveneCommand } from "../session/session_action_command_errors.js";
import type { SessionActionCommandRouteOptions } from "../session/session_action_command_routes.js";
import { sessionDeliveryInterventionPayload } from "../session/session_delivery_intervention_payload.js";
import type { AdminDashboardUser } from "./admin_users_routes.js";

type OwnerAccess = { admin: boolean; ranks: Map<string, number> };
type ActiveSession = { id: string; owner: string | null; owners: string[]; invokers: string[] };
type Snapshot = { sessions: ActiveSession[]; access: Map<string, OwnerAccess> };
type Change = {
  stops: Array<{ session: ActiveSession; reason: OwnerAccessStopReason }>;
  disabledUserId?: string;
  notice?: { user: AdminDashboardUser; names: string[]; disabledAt: string };
};

export type AgentOwnerAccessChange = ReturnType<typeof createAgentOwnerAccessChange>;

export function createAgentOwnerAccessChange(commands: SessionActionCommandRouteOptions) {
  async function readAccess(sql: LivePostgresSql, id: string): Promise<OwnerAccess> {
    const [user] = await sql`SELECT is_admin FROM users WHERE id = ${id} AND NOT disabled`;
    if (!user || user.is_admin === true) return { admin: user?.is_admin === true, ranks: new Map() };
    const policy = await readFolderPolicy(sql, id);
    return {
      admin: false,
      ranks: new Map(policy.visible.map(folder => [folder, levels.indexOf(policy.explain(folder || null).level)])),
    };
  }

  async function snapshot(sql: LivePostgresSql, ownerId?: string, includeInvokers = false): Promise<Snapshot> {
    const rows = await sql<{ session_id: string }[]>`
      SELECT session_id FROM sessions WHERE status IN ('running', 'initializing') ORDER BY session_id
    `;
    const sessions: ActiveSession[] = [];
    const access = new Map<string, OwnerAccess>();
    for (const { session_id: id } of rows) {
      const permission = await resolveAgentEffectivePermission(sql, id);
      const owner = permission.agentOwnerUserId;
      const invokers = permission.invokerChain.flatMap(entry => entry.userId ? [entry.userId] : []);
      const owners = permission.ownerUserIds;
      if (ownerId && !owners.includes(ownerId) && !(includeInvokers && invokers.includes(ownerId))) continue;
      sessions.push({ id, owner, owners, invokers });
      for (const owner of owners) {
        if ((!ownerId || ownerId === owner) && !access.has(owner)) {
          access.set(owner, await readAccess(sql, owner));
        }
      }
    }
    return { sessions, access };
  }

  async function compare(sql: LivePostgresSql, before: Snapshot, disabled?: AdminDashboardUser): Promise<Change> {
    if (disabled?.id) {
      const id = disabled.id;
      const rows = await sql<{ name: string }[]>`
        SELECT name FROM (
          SELECT 0 AS kind, name FROM agent_profiles WHERE owner_user_id = ${id}
          UNION ALL
          SELECT 1, COALESCE(NULLIF(s.display_name, ''), s.session_id)
          FROM sessions s WHERE s.agent_owner_user_id = ${id} AND (
            SELECT entry->'value'->'enabled'
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.metadata) = 'array' THEN s.metadata ELSE '[]'::jsonb END)
              WITH ORDINALITY AS markers(entry, position)
            WHERE entry->>'type' = 'persistent_session' ORDER BY position DESC LIMIT 1
          ) = 'true'::jsonb
        ) owned ORDER BY kind, name
      `;
      return {
        disabledUserId: id,
        stops: before.sessions.filter(s => s.owners.includes(id) || s.invokers.includes(id))
          .map(session => ({ session, reason: "owner disabled" })),
        ...(rows.length ? { notice: { user: disabled, names: rows.map(row => row.name), disabledAt: new Date().toISOString() } } : {}),
      };
    }
    const reduced = new Set<string>();
    for (const [owner, previous] of before.access) {
      const current = await readAccess(sql, owner);
      if (!current.admin && (previous.admin || [...previous.ranks].some(([folder, rank]) => rank > (current.ranks.get(folder) ?? 0)))) {
        reduced.add(owner);
      }
    }
    return {
      stops: before.sessions.filter(s => s.owners.some(owner => reduced.has(owner)))
        .map(session => ({ session, reason: "owner access changed" })),
    };
  }

  async function apply(sql: LivePostgresSql, change: Change): Promise<void> {
    await Promise.all(change.stops.map(async ({ session, reason }) => {
      const { outcome } = await executeInterruptCommand(commands, session.id, reason);
      await recordChange(sql, {
        action: "agent_owner.stop", channel: "system", result: outcome === "unavailable" ? "failed" : "allowed",
        subjectUserId: change.disabledUserId ?? session.owner ?? undefined,
        agentOwnerUserId: session.owner ?? undefined, itemKind: "session", itemId: session.id,
        reason: outcome === "stopped" ? reason : `${reason}: ${outcome}`,
      });
    }));
    if (!change.notice) return;
    const { user, names, disabledAt } = change.notice;
    let target: string | undefined;
    let failure: string | undefined;
    try {
      target = await new SessionDeliveryLookupRepository(sql as unknown as SqlClient).coordinatorSessionId();
      if (!target) {
        failure = "Coordinator is not configured";
      } else {
        const { agentOwnerUserId: coordinatorOwner } = await resolveAgentEffectivePermission(sql, target);
        if (coordinatorOwner) {
          const [activeOwner] = await sql`SELECT id FROM users WHERE id = ${coordinatorOwner} AND NOT disabled`;
          if (!activeOwner) throw new Error("Coordinator owner is inactive");
        }
        const repository = await commands.deliveryRepositoryProvider?.();
        if (!repository) throw new Error("Delivery registration unavailable");
        const text = `[Agent owner disabled] ${user.displayName ?? user.email} (${user.email}) was disabled at ${disabledAt}. Affected agents: ${names.join(", ")}. Hand them to a new owner in Settings > Agents without an owner.`;
        const deliveryId = randomUUID();
        const source = "agent_owner_disabled";
        const canonical = buildCanonicalDeliveryPayload({
          text, user: "system", callerInfo: { source: "system" }, source,
          completionId: deliveryId, relationKey: deliveryId,
        });
        const { row, conflict } = await repository.register({
          ...canonical, deliveryId, targetSessionId: target, source,
          intent: "durable_next_turn", completionId: deliveryId, relationKey: deliveryId,
        });
        if (conflict) throw new Error("Delivery identity conflict");
        const payload = sessionDeliveryInterventionPayload(row);
        if (!payload.ok) throw new Error(payload.message);
        await commands.moveToPersistentRunNode?.(target);
        const response = await executeInterveneCommand(commands, payload.value, deliveryId);
        if (response.status >= 400) {
          failure = `Coordinator delivery returned HTTP ${response.status}`;
        } else if (isRecord(response.body) && response.body.reason === "next_turn_required") {
          failure = "Coordinator did not acknowledge dispatch. The notice is queued for retry";
        }
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    await recordChange(sql, {
      action: "agent_owner.disable_notice", channel: "system", subjectUserId: user.id,
      itemKind: "session", itemId: target, result: failure ? "failed" : "allowed",
      reason: failure ? `Notice not delivered: ${failure}` : "Coordinator notice accepted",
    });
  }

  return { snapshot, compare, apply };
}
