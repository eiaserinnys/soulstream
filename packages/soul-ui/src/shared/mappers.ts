import type { SessionStatus } from "@soulstream/wire-schema";
import type { SessionSummary, LlmUsage, MetadataEntry } from "./types";
import type { ReviewState } from "@soulstream/wire-schema/session-review";
import { normalizeSessionBindingWarnings } from "@soulstream/page-model";
import { normalizeSessionStatus } from "./session-status";
import { normalizeLastMessage } from "./session-activity";

/** snake_case / camelCase 양쪽 응답을 LlmUsage로 변환 */
function toLlmUsage(raw: unknown): LlmUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  return {
    inputTokens: (r.input_tokens ?? r.inputTokens ?? 0) as number,
    outputTokens: (r.output_tokens ?? r.outputTokens ?? 0) as number,
  };
}

/**
 * 서버 응답(snake_case)을 SessionSummary(camelCase)로 변환합니다.
 *
 * 서버의 _task_to_session_info()는 agent_session_id, created_at, updated_at,
 * session_type을 보냅니다. eventCount는 포함하지 않을 수 있습니다.
 */
export function toSessionSummary(raw: Record<string, unknown>): SessionSummary {
  const lastMessage = normalizeLastMessage(raw.last_message ?? raw.lastMessage);
  const feedLastEventId = nullableEventIdField(
    raw,
    "feed_last_event_id",
    "feedLastEventId",
  );
  return {
    agentSessionId: (raw.agent_session_id ?? raw.agentSessionId) as string,
    status: normalizeSessionStatus(raw.status as SessionStatus | undefined),
    reviewRequired: (raw.review_required ?? raw.reviewRequired) === true,
    reviewState: normalizeReviewState(raw.review_state ?? raw.reviewState),
    bindingWarnings: normalizeSessionBindingWarnings(
      raw.binding_warnings ?? raw.bindingWarnings,
    ),
    ...(raw.history_archived === undefined && raw.historyArchived === undefined
      ? {}
      : { historyArchived: (raw.history_archived ?? raw.historyArchived) === true }),
    eventCount: (raw.event_count ?? raw.eventCount ?? 0) as number,
    createdAt: (raw.created_at ?? raw.createdAt) as string | undefined,
    updatedAt: (raw.updated_at ?? raw.updatedAt) as string | undefined,
    completedAt: (raw.completed_at ?? raw.completedAt) as string | undefined,
    prompt: raw.prompt as string | undefined,
    sessionType: (raw.session_type ?? raw.sessionType) as "claude" | "llm" | undefined,
    llmProvider: (raw.llm_provider ?? raw.llmProvider) as string | undefined,
    llmModel: (raw.llm_model ?? raw.llmModel) as string | undefined,
    llmUsage: toLlmUsage(raw.llm_usage ?? raw.llmUsage),
    clientId: (raw.client_id ?? raw.clientId) as string | undefined,
    lastMessage,
    ...(Object.hasOwn(raw, "last_activity") || Object.hasOwn(raw, "lastActivity")
      ? { lastActivity: (raw.last_activity ?? raw.lastActivity ?? null) as SessionSummary["lastActivity"] }
      : {}),
    ...(Array.isArray(raw.persistent_report ?? raw.persistentReport)
      ? { persistentReport: (raw.persistent_report ?? raw.persistentReport) as SessionSummary['persistentReport'] }
      : {}),
    ...(Array.isArray(raw.persistent_report_machine_closed ?? raw.persistentReportMachineClosed)
      ? { persistentReportMachineClosed: (raw.persistent_report_machine_closed ?? raw.persistentReportMachineClosed) as SessionSummary['persistentReportMachineClosed'] }
      : {}),
    ...(Array.isArray(raw.pending_attentions ?? raw.pendingAttentions)
      ? { pendingAttentions: (raw.pending_attentions ?? raw.pendingAttentions) as SessionSummary["pendingAttentions"] }
      : {}),
    ...(typeof (raw.attention_revision ?? raw.attentionRevision) === "number"
      ? { attentionRevision: (raw.attention_revision ?? raw.attentionRevision) as number }
      : {}),
    ...(Array.isArray(raw.recent_notices ?? raw.recentNotices)
      ? { recentNotices: (raw.recent_notices ?? raw.recentNotices) as SessionSummary["recentNotices"] }
      : {}),
    ...(typeof (raw.notification_watermark ?? raw.notificationWatermark) === "number"
      ? { notificationWatermark: (raw.notification_watermark ?? raw.notificationWatermark) as number }
      : {}),
    ...((raw.notices_truncated ?? raw.noticesTruncated) !== undefined
      ? { noticesTruncated: (raw.notices_truncated ?? raw.noticesTruncated) === true }
      : {}),
    metadata: (raw.metadata as MetadataEntry[] | undefined) ?? [],
    cardId: (raw.card_id ?? raw.cardId ?? null) as string | null,
    ...(raw.card_title !== undefined || raw.cardTitle !== undefined
      ? { cardTitle: (raw.card_title ?? raw.cardTitle ?? null) as string | null }
      : {}),
    folderId: (raw.folder_id ?? raw.folderId) as string | null | undefined,
    lastEventId: (raw.last_event_id ?? raw.lastEventId ?? 0) as number,
    ...(feedLastEventId === undefined ? {} : { feedLastEventId }),
    lastReadEventId: (raw.last_read_event_id ?? raw.lastReadEventId ?? 0) as number,
    displayName: (raw.display_name ?? raw.displayName) as string | undefined,
    awaySummary: (raw.away_summary ?? raw.awaySummary) as string | null | undefined,
    nodeId: (raw.node_id ?? raw.nodeId) as string | undefined,
    agentId: (raw.agent_id ?? raw.agentId) as string | undefined,
    agentName: (raw.agent_name ?? raw.agentName) as string | undefined,
    agentPortraitUrl: (raw.agent_portrait_url ?? raw.agentPortraitUrl) as string | undefined,
    backend: raw.backend as string | undefined,
    modelPreset: (raw.model_preset ?? raw.modelPreset) as string | null | undefined,
    reasoningEffort: (raw.reasoning_effort ?? raw.reasoningEffort) as
      | string
      | null
      | undefined,
    modelLabel: (raw.model_label ?? raw.modelLabel) as string | null | undefined,
    model: raw.model as string | null | undefined,
    userName: (raw.user_name ?? raw.userName) as string | undefined,
    userPortraitUrl: (raw.user_portrait_url ?? raw.userPortraitUrl) as string | undefined,
    callerSessionId: (raw.caller_session_id ?? raw.callerSessionId) as string | undefined,
  };
}

function normalizeReviewState(value: unknown): ReviewState {
  return value === "needs_review" || value === "acknowledged"
    ? value
    : "not_required";
}

function nullableEventIdField(
  raw: Record<string, unknown>,
  ...keys: string[]
): number | null | undefined {
  for (const key of keys) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (value === null) return null;
    const parsed = typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}
