/**
 * Node Factory — 이벤트 타입에 따른 노드 생성 및 기존 노드 업데이트
 *
 * createNodeFromEvent: switch-case로 노드만 생성하여 반환 (트리 삽입, Map 조작 없음)
 * applyUpdate: 기존 노드를 수정하는 업데이트 이벤트 처리
 *
 * 주의: text_start는 노드 생성 + 트리 삽입을 동시에 수행하므로
 * tree-placer.ts의 handleTextStart()가 담당합니다.
 */

import type {
  EventTreeNode,
  EventTreeNodeType,
  SoulSSEEvent,
  UserMessageEvent,
  InterventionSentEvent,
  AssistantMessageEvent,
  TextNode,
} from "@shared/types";
import { isAssignedCardContextSnapshotEvent } from "@soulstream/wire-schema/assigned-card-context-snapshot";
import { isCardNoticeInput, isPersistentInitialInstructionInput } from "@soulstream/wire-schema/conversation-visibility";
import { mapAttachmentEventSignals } from "../lib/attachment-event-signals";
import { isCacheKeepaliveInput } from "../lib/persistent-cache-keepalive";
import { isPersistentJevCandidatesDebugEvent, validAtomMatches } from "../lib/persistent-jev-candidates";
import { isPersistentInstructionRecordedDebugEvent } from "../lib/persistent-instruction-recorded";
import { type ProcessingContext, makeNode } from "./processing-context";
import { TRUNCATE_THRESHOLD } from "./event-update";

export { applyPendingResolution, applyUpdate } from "./event-update";

const PLACEHOLDER_TEXT = new Set(["{}", "[]", "null", "undefined"]);

function eventInputPayload(event: SoulSSEEvent): Record<string, unknown> {
  const record = event as unknown as Record<string, unknown>;
  const payload = record.payload;
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : record;
}

function inputMessageFields(event: UserMessageEvent | InterventionSentEvent) {
  const callerInfo = event.caller_info;
  const payload = eventInputPayload(event);
  return {
    ...mapAttachmentEventSignals(event),
    context: event.context,
    agentInfo: callerInfo?.source === "agent" ? {
      source: "agent" as const,
      agent_node: callerInfo.agent_node ?? "",
      agent_id: callerInfo.agent_id ?? null,
      agent_name: callerInfo.agent_name ?? null,
    } : undefined,
    callerInfo,
    inputId: event.input_id,
    cacheKeepalive: isCacheKeepaliveInput(event),
    cardNotice: isCardNoticeInput(event.type, payload),
    initialInstruction: isPersistentInitialInstructionInput(event.type, payload),
  };
}

function settledNode(
  id: string,
  type: EventTreeNodeType,
  content: string,
  fields?: Record<string, unknown>,
): EventTreeNode {
  return makeNode(id, type, content, { completed: true, ...fields });
}

function meaningfulDisplayText(value: string): string {
  const text = value.trim();
  if (!text || PLACEHOLDER_TEXT.has(text)) return "";
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

function appServerStreamKey(event: SoulSSEEvent): string | null {
  const streamIdentity = (event as unknown as { streamIdentity?: unknown }).streamIdentity;
  if (typeof streamIdentity === "string" && streamIdentity) return streamIdentity;
  const toolUseId = (event as unknown as { tool_use_id?: unknown }).tool_use_id;
  return typeof toolUseId === "string" && toolUseId ? toolUseId : null;
}

function positiveSafeInteger(value: unknown): number | undefined {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value > 0
    ? value
    : undefined;
}

/** LLM 세션의 messages 배열에서 마지막 user 메시지 콘텐츠를 추출한다. */
function extractLastUserContent(messages?: Array<{role: string; content: unknown}>): string {
  if (!messages) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      const content = messages[i].content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content
          .filter((p): p is {type: string; text: string} =>
            typeof p === "object" && p !== null && p.type === "text")
          .map(p => p.text)
          .join(" ");
      }
      return "";
    }
  }
  return "";
}

/**
 * 이벤트에서 새 노드를 생성합니다.
 *
 * 생성형 이벤트만 노드를 반환하고, 업데이트형 이벤트는 null을 반환합니다.
 * 반환된 노드는 아직 트리에 삽입되지 않았고, Map에도 등록되지 않았습니다.
 * placeInTree()가 트리 삽입과 Map 등록을 담당합니다.
 *
 * 생성형: user_message, system_message, intervention_sent, thinking, tool_start, complete, error, result, compact, input_request, assistant_message, assistant_error
 * 무시: subagent_start, subagent_stop (R4: 가상 노드 미생성)
 * 업데이트형 (null 반환): session, text_start/delta/end, tool_result
 */
export function createNodeFromEvent(
  event: SoulSSEEvent,
  eventId: number,
): EventTreeNode | null {
  switch (event.type) {
    case "user_message":
      return settledNode(`user-msg-${eventId}`, "user_message", event.text ?? extractLastUserContent(event.messages), {
        user: event.user ?? event.client_id ?? "llm-proxy",
        ...inputMessageFields(event),
      });

    case "system_message":
      return settledNode(`system-msg-${eventId}`, "system_message", event.text);

    case "report_timeline":
      return settledNode(`report-timeline-${eventId}`, "report_timeline", event.title, {
        line: {
          line_key: event.line_key,
          status: event.status,
          title: event.title,
          detail: event.detail,
          card_id: event.card_id,
          card_number: event.card_number,
          ...(event.question_id === undefined ? {} : { question_id: event.question_id }),
        },
      });

    case "report_timeline_question_closed":
      return settledNode(`report-timeline-question-closed-${eventId}`, "report_timeline_question_closed", "", {
        closures: event.closures,
      });

    case "generation_started":
      return settledNode(`generation-started-${eventId}`, "generation_started", "", {
        timestamp: event.timestamp,
        contextReset: event.context_reset,
      });

    case "session_notification":
      return settledNode(`session-notification-${event.delivery_id}`, "session_notification", event.text, {
        eventId,
        deliveryId: event.delivery_id,
        deliveryIntent: event.delivery_intent,
        source: event.source,
        disposition: event.disposition,
        completionId: event.completion_id,
        relationKey: event.relation_key,
        rateLimitType: event.rate_limit_type,
        resetsAt: event.resets_at,
        timestamp: event.timestamp,
      });

    case "intervention_sent":
      return settledNode(`intervention-${eventId}`, "intervention", event.text, {
        user: event.user,
        ...inputMessageFields(event),
      });

    case "thinking": {
      const thinking = meaningfulDisplayText(event.thinking ?? event.text ?? "");
      if (!thinking) return null;
      const truncated = thinking.length > TRUNCATE_THRESHOLD;
      return settledNode(
        `thinking-${eventId}`,
        "thinking",
        truncated ? thinking.slice(0, TRUNCATE_THRESHOLD) : thinking,
        {
          truncation: event.truncation,
          ...(truncated && !event.truncation && { isTruncated: true, fullContentEventId: eventId }),
        },
      );
    }

    // R4/P0-A: subagent/runtime status events are state-only; no timeline node.
    case "subagent_start":
    case "claude_runtime_session_state":
    case "claude_runtime_task_started":
    case "claude_runtime_task_created":
    case "claude_runtime_task_updated":
    case "claude_runtime_task_progress":
    case "claude_runtime_task_completed":
    case "claude_runtime_task_notification":
    case "claude_runtime_notification":
    case "claude_runtime_remote_trigger":
    case "claude_runtime_transcript_mirror_error":
    case "claude_runtime_hook_event":
    case "claude_runtime_mode_state":
    case "claude_runtime_schedule_updated":
    case "claude_runtime_schedule_deleted":
      return null;

    case "tool_start":
      return makeNode(`tool-${eventId}`, "tool", "", {
        toolName: event.tool_name,
        toolInput: event.tool_input,
        inputTruncation: event.truncation,
        toolUseId: event.tool_use_id,
        toolTraceId: event.timeline_id,
        timestamp: event.timestamp,
      });

    case "complete":
      return settledNode(`complete-${eventId}`, "complete", event.result ?? "", {
        usage: event.usage,
        totalCostUsd: event.total_cost_usd,
        turnCostUsd: event.turn_cost_usd,
        sessionCostUsd: event.session_cost_usd,
        sessionCostPartial: event.session_cost_partial,
        ...mapAttachmentEventSignals(event),
      });

    case "context_usage":
      return settledNode(`context-usage-${eventId}`, "context_usage", "", {
        contextUsageData: {
          usedTokens: event.used_tokens,
          maxTokens: event.max_tokens,
          percent: event.percent,
          estimated: event.estimated,
        },
      });

    case "error": {
      const isRetrying = event.will_retry === true;
      return settledNode(`error-${eventId}`, "error", event.message, {
        isError: !isRetrying,
        errorCode: event.error_code,
        rateLimitType: event.rate_limit_type,
        resetsAt: event.resets_at,
        ...(isRetrying ? { isRetrying: true } : {}),
      });
    }

    case "result":
      return settledNode(`result-${eventId}`, "result", event.output ?? "", {
        timestamp: event.timestamp,
        usage: event.usage,
        totalCostUsd: event.total_cost_usd,
        stopReason: event.stop_reason,
        errors: event.errors,
        modelUsage: event.model_usage,
        permissionDenials: event.permission_denials,
      });

    case "compact":
      return settledNode(`compact-${eventId}`, "compact", event.message ?? "");

    case "input_request":
      return makeNode(`input-request-${eventId}`, "input_request", event.questions[0]?.question ?? "", {
        requestId: event.request_id,
        toolUseId: event.tool_use_id,
        questions: event.questions,
        timestamp: event.timestamp,
        responded: false,
        receivedAt: event.started_at * 1000,
        timeoutSec: event.timeout_sec,
      });

    case "tool_approval_requested":
      return makeNode(`tool-approval-${eventId}`, "tool_approval", event.tool_name, {
        approvalId: event.approval_id,
        toolUseId: event.tool_use_id,
        toolName: event.tool_name,
        toolInput: event.tool_input,
        agentName: event.agent_name,
        timestamp: event.timestamp,
        resolved: false,
      });

    case "assistant_message":
      return settledNode(`asst-msg-${eventId}`, "assistant_message", event.content, {
        ui: event.ui,
        model: event.model,
        provider: event.provider,
        usage: event.usage,
        truncation: event.truncation,
        timestamp: event.timestamp,
        ...mapAttachmentEventSignals(event),
      });

    case "away_summary":
      return settledNode(`away-summary-${eventId}`, "away_summary", event.content, {
        timestamp: event.timestamp,
      });

    case "personal_atom_matches":
      if (!validAtomMatches(event)) return null;
      return settledNode(`personal-atom-matches-${event.input_id}-live`, event.type, "", {
        preparedInputId: event.input_id, matches: event.matches,
      });

    case "debug": {
      if (isAssignedCardContextSnapshotEvent(event)) {
        const { capture } = event;
        if (
          capture.identityMissing
          || !capture.registrationId
          || !capture.executionCommandId
          || !capture.inputId
        ) return null;
        return settledNode(`assigned-card-context-${eventId}`, "assigned_card_context", "", {
          preparedInputId: capture.inputId,
          capture,
          timestamp: event.timestamp,
        });
      }
      if (isPersistentJevCandidatesDebugEvent(event)) {
        return settledNode(`persistent-jev-candidates-${eventId}`, "persistent_jev_candidates", "", {
          preparedInputId: event.observation.input_id,
          candidates: event.observation.selected,
          timestamp: event.timestamp,
        });
      }
      if (isPersistentInstructionRecordedDebugEvent(event)) {
        return settledNode(`persistent-instruction-recorded-${eventId}`, "persistent_instruction_recorded", "", {
          preparedInputId: event.input_id,
          instructions: event.instructions,
          capReached: event.cap_reached,
          timestamp: event.timestamp,
        });
      }
      return null;
    }

    case "turn_summary":
      if (typeof event.content !== "string" || event.content.trim().length === 0) return null;
      return settledNode(`turn-summary-${eventId}`, "turn_summary", event.content.trim(), {
        turnStartEventId: positiveSafeInteger(event.turn_start_event_id),
        finalResponseEventId: positiveSafeInteger(event.final_response_event_id),
        summaryParentEventId: positiveSafeInteger(event.parent_event_id),
        timestamp: event.timestamp,
      });

    case "assistant_error":
      return settledNode(`asst-error-${eventId}`, "assistant_error", `API Error: ${event.error_type}`, {
        isError: true,
        errorType: event.error_type,
        model: event.model,
        messageId: event.message_id,
        timestamp: event.timestamp,
      });

    default:
      return null;
  }
}

export function applyFinalAssistantMessageToLiveText(
  event: SoulSSEEvent,
  eventId: number,
  ctx: ProcessingContext,
): TextNode | null {
  if (event.type !== "assistant_message") return null;
  if ((event as unknown as { _final_for_live_stream?: unknown })._final_for_live_stream !== true) {
    return null;
  }
  const streamKey = appServerStreamKey(event);
  if (!streamKey) return null;
  ctx.finalizedTextStreams.add(streamKey);
  ctx.resetRequiredTextStreams.delete(streamKey);
  const target = ctx.nodeMap.get(`app-server-agent-message:${streamKey}`);
  if (!target || target.type !== "text") return null;
  const e = event as AssistantMessageEvent;
  target.content = e.content;
  target.completed = true;
  target.textCompleted = true;
  target.truncation = e.truncation;
  Object.assign(target, mapAttachmentEventSignals(e));
  if (eventId > 0) {
    target.eventId = eventId;
    ctx.nodeMap.set(String(eventId), target);
  }
  if (ctx.activeTextTarget === target) ctx.activeTextTarget = null;
  return target;
}

/** Allows the server's durable-final reassertion to repair transient/reset state below the cursor. */
export function canApplyReassertedLiveTextFinal(
  event: SoulSSEEvent,
  eventId: number,
  lastEventId: number,
  ctx: ProcessingContext,
): boolean {
  if (
    eventId <= 0
    || eventId > lastEventId
    || event.type !== "assistant_message"
    || (event as unknown as { _final_for_live_stream?: unknown })._final_for_live_stream !== true
  ) return false;
  const streamKey = appServerStreamKey(event);
  if (!streamKey) return false;
  return ctx.resetRequiredTextStreams.has(streamKey)
    || ctx.nodeMap.get(`app-server-agent-message:${streamKey}`)?.type === "text";
}
