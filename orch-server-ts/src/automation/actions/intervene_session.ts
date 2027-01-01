import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import {
  readStoredPersistentSettings,
  resolveNotifyNodeConnected,
} from "@soulstream/wire-schema/persistent-session-settings";
import type { RegisterSessionDeliveryRequest } from "@soulstream/mcp-contract";
import type { SqlClient } from "../../control_plane/control_plane_types.js";
import { registerSessionDelivery } from "../../control_plane/repositories/session_delivery_relation_repository.js";
import { librarianRunMessage } from "../../librarian/librarian.js";
import { intervenePayload, type InterveneNodeCommandPayload } from "../../session/session_action_command_payloads.js";
import { renderTemplate } from "../ast.js";
import { snapshotEvent } from "./support.js";
import type { Action, RunRow, Sql } from "../types.js";

export type InterveneAction = Extract<Action, { type: "intervene_session" }>;
export type InterveneTargetBinding = InterveneAction["targetBinding"];

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveInterveneTarget(
  sql: Sql,
  sourceCardId: string | null,
  binding: InterveneTargetBinding,
): Promise<string | null> {
  if (binding === "pas.node_alerts") return null;
  if (binding === "card.assignee_session") {
    if (!sourceCardId || !UUID_LIKE.test(sourceCardId)) return null;
    const [card] = await sql<{ assignee_session_id: string | null }[]>`
      SELECT assignee_session_id FROM cards WHERE id=${sourceCardId}`;
    return card?.assignee_session_id ?? null;
  }
  if (binding === "librarian.team") {
    const [row] = await sql<{ session_id: string | null }[]>`
      SELECT value->>'session_id' AS session_id FROM system_settings WHERE setting_key='librarian'`;
    return row?.session_id?.trim() || null;
  }
  if (!sourceCardId || !UUID_LIKE.test(sourceCardId)) return null;
  const [card] = await sql<{ folder_id: string }[]>`SELECT folder_id FROM cards WHERE id=${sourceCardId}`;
  if (!card) return null;
  const [folder] = await sql<{ settings: unknown }[]>`SELECT settings FROM folders WHERE id=${card.folder_id}`;
  const settings = folder?.settings && typeof folder.settings === "object"
    ? folder.settings as Record<string, unknown>
    : {};
  const bindings = settings.automationBindings && typeof settings.automationBindings === "object"
    ? settings.automationBindings as Record<string, unknown>
    : {};
  const advisor = bindings.advisor;
  if (typeof advisor !== "string" || !advisor.trim()) return null;
  const [direct] = await sql<{ session_id: string }[]>`
    SELECT session_id FROM sessions WHERE session_id=${advisor} LIMIT 1`;
  if (direct) return direct.session_id;
  const [agentSession] = await sql<{ session_id: string }[]>`
    SELECT session_id FROM sessions WHERE agent_id=${advisor}
    ORDER BY (pas_kind IS NOT DISTINCT FROM 'team') DESC, updated_at DESC NULLS LAST
    LIMIT 1`;
  return agentSession?.session_id ?? null;
}

export function buildInterveneTemplateData(run: RunRow, event: ReturnType<typeof snapshotEvent>): Record<string, unknown> {
  const payload = event.payload ?? {};
  const unitKey = run.unit_key ?? (typeof payload.unitKey === "string" ? payload.unitKey : "");
  return {
    ...payload,
    triggerId: run.trigger_id,
    "trigger.id": run.trigger_id,
    cardId: run.card_id ?? event.cardId ?? run.subject_id,
    unitKey,
    "card.unitKey": unitKey,
    "review.consecutiveFailsSincePass": payload.consecutiveFailsSincePass ?? null,
    "event.headShaMatchesCardHead": payload.headShaMatchesCardHead ?? null,
    "event.adviceVerdict": payload.adviceVerdict ?? payload.verdict ?? null,
    "event.verdict": payload.verdict ?? null,
  };
}

export type PreparedInterventionDelivery = {
  readonly targetSessionId: string;
  readonly deliveryId: string;
  readonly payload: InterveneNodeCommandPayload;
};

export type PreparedInterventionResult =
  | { kind: "suppressed"; reason: "setup_required"; preserveRuleHealth?: boolean }
  | {
    kind: "prepared";
    text: string;
    targetBinding: InterveneTargetBinding;
    deliveries: PreparedInterventionDelivery[];
  };

async function resolveNodeAlertSessions(sql: Sql, defaultPasAgentId: string | null): Promise<string[]> {
  const rows = await sql<{ session_id: string; agent_id: string | null; metadata: unknown }[]>`
    SELECT session_id, agent_id, metadata FROM sessions
    WHERE metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
    ORDER BY created_at ASC, session_id ASC
  `;
  const targets: string[] = [];
  for (const row of rows) {
    const stored = readStoredPersistentSettings(row.metadata, [])?.notify_node_connected;
    if (!resolveNotifyNodeConnected(stored, row.agent_id, defaultPasAgentId)) continue;
    targets.push(row.session_id);
  }
  return targets;
}

export async function prepareInterveneSessionTx(
  sql: Sql,
  input: {
    run: RunRow;
    action: InterveneAction;
    nowMs: number;
    defaultPasAgentId?: string | null;
  },
): Promise<PreparedInterventionResult> {
  const { run, action } = input;
  const event = snapshotEvent(run);
  const sourceCardId = run.card_id ?? event.cardId ?? null;
  const nodeAlerts = action.targetBinding === "pas.node_alerts";
  let targetSessionIds: string[];
  if (nodeAlerts) {
    targetSessionIds = await resolveNodeAlertSessions(sql, input.defaultPasAgentId ?? null);
    if (targetSessionIds.length === 0) {
      return { kind: "suppressed", reason: "setup_required", preserveRuleHealth: true };
    }
  } else {
    const targetSessionId = await resolveInterveneTarget(sql, sourceCardId, action.targetBinding);
    if (!targetSessionId) return { kind: "suppressed", reason: "setup_required" };
    const [targetSession] = await sql<{ session_id: string }[]>`
      SELECT session_id FROM sessions WHERE session_id=${targetSessionId} LIMIT 1`;
    if (!targetSession) return { kind: "suppressed", reason: "setup_required" };
    targetSessionIds = [targetSessionId];
  }
  const data = buildInterveneTemplateData(run, event);
  let source: { id: string; folder_id: string; title: string; number: number | null; status: string } | null = null;
  if (sourceCardId && UUID_LIKE.test(sourceCardId)) {
    const [row] = await sql<{ id: string; folder_id: string; title: string; number: number | null; status: string }[]>`
      SELECT id,folder_id,title,number,status FROM cards WHERE id=${sourceCardId}`;
    source = row ?? null;
  }
  if (source) {
    data.cardId = source.id;
    data.cardTitle = source.title;
    data.cardNumber = source.number === null ? "" : String(source.number);
    data["card.status"] = source.status;
    data["card.folderId"] = source.folder_id;
  }
  const text = action.messageTemplate === "librarian.run@1"
    ? librarianRunMessage(action.cardLimit ?? 50)
    : renderTemplate(action.messageTemplate, data);
  const deliveries: PreparedInterventionDelivery[] = [];
  const createdAt = new Date(input.nowMs);
  for (const targetSessionId of targetSessionIds) {
    const deliveryId = nodeAlerts ? `${run.run_id}:${targetSessionId}` : run.run_id;
    const parsed = intervenePayload(targetSessionId, {
      text,
      user: "system",
      delivery_id: deliveryId,
      delivery_intent: "durable_next_turn",
      source: "automation",
      completion_id: deliveryId,
      relation_key: deliveryId,
      created_at: createdAt.toISOString(),
      caller_info: { source: "system" },
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const canonical = buildCanonicalDeliveryPayload({
      text,
      user: "system",
      source: "automation",
      completionId: deliveryId,
      relationKey: deliveryId,
      callerInfo: { source: "system" },
    });
    const request: RegisterSessionDeliveryRequest = {
      deliveryId,
      targetSessionId,
      relationKey: deliveryId,
      completionId: deliveryId,
      intent: "durable_next_turn",
      source: "automation",
      producerKind: "automation",
      producerId: run.run_id,
      payloadHash: canonical.payloadHash,
      payload: canonical.payload,
      createdAt,
    };
    const registered = await registerSessionDelivery(
      sql as unknown as SqlClient,
      request,
      false,
    );
    if (registered.conflict) throw new Error("자동화 세션 배달 식별 충돌");
    deliveries.push({ targetSessionId, deliveryId, payload: parsed.value });
  }
  const resultRef = nodeAlerts
    ? {
      deliveryId: run.run_id,
      targetSessionIds,
      intent: "durable_next_turn",
      triggerId: run.trigger_id,
    }
    : {
      deliveryId: run.run_id,
      targetSessionId: targetSessionIds[0],
      intent: "durable_next_turn",
      triggerId: run.trigger_id,
    };
  await sql`UPDATE automation_runs SET result_ref=${sql.json(resultRef)}, updated_at=now()
    WHERE run_id=${run.run_id}`;
  return { kind: "prepared", text, targetBinding: action.targetBinding, deliveries };
}

export function interventionResponseSucceeded(response: { status: number; body: unknown }): boolean {
  if (response.status !== 200 || !response.body || typeof response.body !== "object") return false;
  const body = response.body as Record<string, unknown>;
  return body.outcome === "delivered"
    || body.outcome === "auto_resumed"
    || body.outcome === "queued"
    || body.delivered === true;
}

export function interventionResponseUnknown(response: { status: number; body: unknown }): boolean {
  if (response.status !== 200 || !response.body || typeof response.body !== "object") return false;
  const body = response.body as Record<string, unknown>;
  return body.outcome === "unknown" || body.delivered === null;
}

export function interventionBackoffMs(attempts: number): number {
  return Math.min(3_600_000, 60_000 * 2 ** Math.max(0, attempts - 1));
}
