import type { CallerInfo, ContextItem, EventTruncation } from "@soulstream/wire-schema";
import { intlLocale, type Language, type Translate } from "@soulstream/i18n";
import type {
  EventTreeNode,
  SessionNode,
  ThinkingNode,
  TextNode,
  ToolNode,
  CompleteNode,
  ContextUsageNode,
  UserMessageNode,
  SystemMessageNode,
  SessionNotificationNode,
  InterventionNode,
  AssistantMessageNode,
  InputRequestNodeDef,
  InputRequestQuestion,
  ToolApprovalNodeDef,
  TokenUsage,
  TurnSummaryNode,
  AssignedCardContextNode,
  GenerationStartedNode,
  PersistentJevCandidatesNode,
  PersistentInstructionRecordedNode,
  PersistentInstructionRecordedData,
  AttachmentEventSignalFields,
  ReportTimelineNode,
  ReportTimelineQuestionClosedNode,
} from "@shared/types";
import type { ReportTimelineQuestionClosed, ReportTimelineRowLine } from "@soulstream/wire-schema/persistent-report";
import { mapAttachmentMessageSignals, sameAttachmentMessageSignals } from "./attachment-event-signals";
import { extractNodeEventId } from "./event-tree-id";
import { placeTurnSummariesAtResponseAnchors } from "./turn-summary-projection";
import { placeAssignedCardContextsAtInputAnchors } from "./assigned-card-context-projection";
import { placePersistentJevCandidatesAtInputAnchors } from "./persistent-jev-candidates";
import { placePersistentInstructionRecordedAtTurnEnds } from "./persistent-instruction-recorded";
import { formatRateLimitNotice } from "./rate-limit-notice";
import { getSystemTimezone } from "../hooks/useAtomPublicUrl";
import { formatRetryingErrorHistory } from "../shared/sse-events";
import { formatTurnCompleteStats, turnCompleteLabel } from "./turn-usage-format";
import { formatAssignedCardContextSnapshot } from "./assigned-card-context-content";

export { extractEventId } from "./event-tree-id";

/** Chat 탭에 표시되는 메시지 단위 */
export interface ChatMessage extends AttachmentEventSignalFields {
  id: string;
  role: "user" | "assistant" | "tool" | "system" | "system_message" | "notification" | "intervention" | "input_request" | "tool_approval" | "away_summary";
  /** 메인 표시 텍스트 */
  content: string;
  /** complete 전용: 라벨과 분리해 우측 정렬할 비용·토큰 수치 */
  captionStats?: string;
  /** manuscript-only source data for the PAS turn usage projection. */
  contextUsageData?: ContextUsageNode["contextUsageData"];
  reportTimeline?: ReportTimelineRowLine;
  /** 닫힘 이벤트가 실은 질문 닫힘 목록. 접기가 앞선 질문 줄 상태를 바꾸고 이 항목은 뺀다. */
  reportTimelineClosures?: readonly ReportTimelineQuestionClosed[];
  turnCostUsd?: number;
  sessionCostUsd?: number;
  sessionCostPartial?: boolean;
  turnUsageCaption?: {
    title: string;
    contextText?: string;
    completeText?: string;
    expandedByDefault?: boolean;
  };
  turnSummaryCaption?: {
    treeNodeId: string;
    content: string;
  };
  cacheKeepalive?: boolean;
  cardNotice?: boolean;
  initialInstruction?: boolean;
  contextReset?: boolean;
  timestamp?: number;
  /** thinking 전용: 접기 토글에 표시할 내면 사고 텍스트 */
  thinkingContent?: string;
  /** tool 전용 */
  toolName?: string;
  toolDurationMs?: number;
  isError?: boolean;
  /** error 이벤트에서 자동 재연결이 발생했음을 나타내는 표시 정보 */
  isRetrying?: boolean;
  /** tool 전용: 도구 입력 파라미터 */
  toolInput?: Record<string, unknown> | string;
  /** tool 전용: 도구 실행 결과 */
  toolResult?: string;
  /** tool 전용: 상세 trace lazy-load 식별자 */
  toolTraceId?: string;
  /** text/thinking 전용: 스트리밍 중 여부 */
  isStreaming?: boolean;
  /** result 전용 */
  usage?: TokenUsage;
  totalCostUsd?: number;
  durationMs?: number;
  /** 원본 트리 노드 ID (클릭 시 Detail 연동용) */
  treeNodeId: string;
  treeNodeType: string;
  /** assistant_message 전용: LLM 모델명 */
  model?: string;
  /** assistant_message 전용: LLM 프로바이더 */
  provider?: string;
  /** assistant_message 전용: published chat UI envelope */
  ui?: unknown;
  /** 콘텐츠가 truncate 되었는지 여부 (큰 toolResult/thinking) */
  isTruncated?: boolean;
  /** truncate된 경우, 전체 내용을 가진 원본 이벤트 ID */
  fullContentEventId?: number;
  truncation?: EventTruncation;
  toolInputTruncation?: EventTruncation;
  toolResultTruncation?: EventTruncation;
  /** input_request 전용: 질문 목록 */
  questions?: InputRequestQuestion[];
  /** input_request 전용: 요청 ID */
  requestId?: string;
  /** input_request 전용: 응답 완료 여부 */
  responded?: boolean;
  /** input_request 전용: 만료 여부 */
  expired?: boolean;
  /** input_request 전용: 클라이언트 수신 시각 (Date.now()) */
  receivedAt?: number;
  /** input_request 전용: 응답 대기 타임아웃 (초) */
  timeoutSec?: number;
  /** tool_approval 전용 */
  approvalId?: string;
  approvalDecision?: "approved" | "rejected";
  approvalResolved?: boolean;
  approvalMessage?: string;
  /** user_message 전용: 구조화된 맥락 항목 배열 */
  contextItems?: ContextItem[];
  /** complete 표시용 파생 ID 배열. wire/node의 durable ref와 분리한다. */
  attachmentDisplayIds?: readonly string[];
  /** user_message 전용: 에이전트 발신자 메타데이터 (caller_info.source==="agent"에서 도출) */
  agentInfo?: {
    source: "agent";
    agent_node: string;
    agent_id: string | null;
    agent_name: string | null;
  };
  /**
   * user_message 전용: 메시지 단위 발신자 신원 (atom ed3a216d).
   * UserMessage가 메시지 단위 caller_info.avatar_url/display_name을 우선 사용하여
   * 멀티-소스 세션에서 메시지마다 발신자 표시. 세션-수준 metadata propagation에 의존하지 않는다.
   */
  callerInfo?: CallerInfo;
  /** manuscript-only presentation group for consecutive agent-originated user rows. */
  manuscriptAgentMessages?: ChatMessage[];
  /** DB 이벤트 ID. 히스토리-라이브 병합 시 dedup 기준. */
  eventId?: number;
  /** session_notification 전용 exactly-once 식별자. */
  deliveryId?: string;
  /** session_notification 전용 전달 의도. */
  deliveryIntent?: SessionNotificationNode["deliveryIntent"];
  /** session_notification 전용 발신 경로. */
  source?: string;
  /** session_notification 전용 전달 결과. */
  deliveryDisposition?: "queued" | "auto_resume";
  /** turn_summary 전용: 실제 렌더 행에 결합할 우선·대체 anchor. */
  summaryFinalResponseEventId?: number;
  summaryParentEventId?: number;
  /** user/intervention 입력과 준비 스냅샷을 결합하는 동일 input UUID. */
  inputId?: string;
  /** assigned_card_context 전용 exact anchor. */
  preparedInputId?: string;
  /** assigned_card_context 전용 capture 시점의 카드 수. */
  assignedCardCount?: number;
  /** persistent_jev_candidates 전용 후보 표시값. */
  jevCandidates?: import("./persistent-jev-candidates").PersistentJevCandidate[];
  /** persistent_instruction_recorded 전용 캡션 표시값. */
  persistentInstructionRecorded?: PersistentInstructionRecordedData;
}

/**
 * Identity 보존 캐시 — treeNodeId → 직전 호출에서 만든 ChatMessage.
 *
 * tree-placer는 children 의 *위치 삽입* (fast-path push 또는 sorted splice) 만 하고
 * 노드 reference 필드 mutation은 하지 않으므로
 * (toolInput, contextItems, agentInfo 등 object reference 필드는 같은 노드에 대해 동일),
 * 같은 treeNodeId의 이전 ChatMessage와 새로 만든 ChatMessage가 shallowEqual이면
 * 이전 reference를 그대로 재사용한다.
 *
 * 이 identity 보존 덕분에 VirtualizedItem(React.memo)이 props 변경 없음으로
 * 인식하여 재렌더를 건너뛴다 → flashing 해소.
 *
 * 세션 전환 시에는 session-slice가 clearFlattenTreeCache()를 호출하여
 * 이전 세션 항목이 새 세션에 누설되지 않도록 한다.
 */
const messageCache = new Map<string, ChatMessage>();

/** 캐시를 비운다. 세션 전환 시 호출. */
export function clearFlattenTreeCache(): void {
  messageCache.clear();
}

/**
 * ChatMessage 모든 필드를 얕게 비교한다.
 *
 * - primitive (string, number, boolean): === (값 비교)
 * - object reference (toolInput, contextItems, agentInfo, questions, usage): === (reference)
 *
 * Reference 비교 안전성: tree-placer는 children 위치 삽입 (push 또는 splice) 만 하고
 * 노드의 toolInput 등 object reference 필드를 재할당하지 않는다.
 * 같은 treeNodeId를 두 번 traverse하면 해당 필드의 reference는 동일하므로 === 충분.
 *
 * content/isStreaming은 text_delta로 갱신될 수 있으나 string/boolean이라 자동 값 비교.
 */
function shallowEqualChatMessage(a: ChatMessage, b: ChatMessage): boolean {
  return (
    a.id === b.id &&
    a.role === b.role &&
    a.content === b.content &&
    a.captionStats === b.captionStats &&
    a.contextUsageData === b.contextUsageData &&
    a.turnCostUsd === b.turnCostUsd &&
    a.sessionCostUsd === b.sessionCostUsd &&
    a.sessionCostPartial === b.sessionCostPartial &&
    a.turnUsageCaption === b.turnUsageCaption &&
    a.turnSummaryCaption === b.turnSummaryCaption &&
    a.timestamp === b.timestamp &&
    a.thinkingContent === b.thinkingContent &&
    a.toolName === b.toolName &&
    a.toolDurationMs === b.toolDurationMs &&
    a.isError === b.isError &&
    a.toolInput === b.toolInput &&
    a.toolResult === b.toolResult &&
    a.toolTraceId === b.toolTraceId &&
    a.isStreaming === b.isStreaming &&
    a.usage === b.usage &&
    a.totalCostUsd === b.totalCostUsd &&
    a.durationMs === b.durationMs &&
    a.treeNodeId === b.treeNodeId &&
    a.treeNodeType === b.treeNodeType &&
    a.model === b.model &&
    a.provider === b.provider &&
    a.ui === b.ui &&
    a.isTruncated === b.isTruncated &&
    a.fullContentEventId === b.fullContentEventId &&
    sameEventTruncation(a.truncation, b.truncation) &&
    sameEventTruncation(a.toolInputTruncation, b.toolInputTruncation) &&
    sameEventTruncation(a.toolResultTruncation, b.toolResultTruncation) &&
    a.questions === b.questions &&
    a.requestId === b.requestId &&
    a.responded === b.responded &&
    a.expired === b.expired &&
    a.receivedAt === b.receivedAt &&
    a.timeoutSec === b.timeoutSec &&
    a.approvalId === b.approvalId &&
    a.approvalDecision === b.approvalDecision &&
    a.approvalResolved === b.approvalResolved &&
    a.approvalMessage === b.approvalMessage &&
    a.contextItems === b.contextItems &&
    a.agentInfo === b.agentInfo &&
    a.callerInfo === b.callerInfo &&
    a.manuscriptAgentMessages === b.manuscriptAgentMessages &&
    a.eventId === b.eventId &&
    a.summaryFinalResponseEventId === b.summaryFinalResponseEventId &&
    a.summaryParentEventId === b.summaryParentEventId
    && a.inputId === b.inputId
    && a.cacheKeepalive === b.cacheKeepalive
    && a.cardNotice === b.cardNotice
    && a.initialInstruction === b.initialInstruction
    && a.contextReset === b.contextReset
    && a.preparedInputId === b.preparedInputId
    && a.assignedCardCount === b.assignedCardCount
    && a.jevCandidates === b.jevCandidates
    && (
      a.persistentInstructionRecorded === b.persistentInstructionRecorded
      || (
        a.persistentInstructionRecorded !== undefined
        && b.persistentInstructionRecorded !== undefined
        && a.persistentInstructionRecorded.instructions === b.persistentInstructionRecorded.instructions
        && a.persistentInstructionRecorded.capReached === b.persistentInstructionRecorded.capReached
      )
    )
    && sameAttachmentMessageSignals(a, b)
  );
}

function sameEventTruncation(
  a: EventTruncation | undefined,
  b: EventTruncation | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.original_bytes !== b.original_bytes) return false;
  if (a.attachment === b.attachment) return true;
  if (!a.attachment || !b.attachment) return false;
  return a.attachment.attachment_id === b.attachment.attachment_id
    && a.attachment.name === b.attachment.name
    && a.attachment.mime_type === b.attachment.mime_type
    && a.attachment.byte_size === b.attachment.byte_size
    && a.attachment.checksum_sha256 === b.attachment.checksum_sha256
    && a.attachment.width === b.attachment.width
    && a.attachment.height === b.attachment.height
    && a.attachment.preview_kind === b.attachment.preview_kind
    && a.attachment.preview_mime_type === b.attachment.preview_mime_type;
}

/**
 * 이벤트 트리를 flat한 ChatMessage 리스트로 변환합니다.
 *
 * - session 루트 노드는 skip (children만 순회)
 * - 각 노드 타입별 ChatMessage 변환
 * - children 재귀: Phase 2-A 평탄화 후엔 root.children 1depth 평면이라 결과적으로 1회 순회.
 *   재귀 코드는 안전망으로 유지 — 향후 옵션 A 전환(events 배열 직역)이나 다른 트리 구조
 *   재도입 시 호환성을 잃지 않도록.
 * - identity 보존: 같은 treeNodeId의 이전 ChatMessage가 shallowEqual이면 재사용
 *   (atom b0c41f5c — VirtualizedItem React.memo 동작에 필수, 평탄화 후에도 보존)
 */
export interface FlattenTreeText {
  t: Translate;
  language: Language;
}

export interface FlattenTreeOptions {
  includePersistentTurnUsage?: boolean;
  hideCardStatusTimelineRows?: boolean;
  text?: FlattenTreeText;
}

const UNTRANSLATED_TEXT: FlattenTreeText = { t: key => key, language: "en" };

export interface FlattenTreeCache {
  flattenTree: (root: EventTreeNode | null, options?: FlattenTreeOptions) => ChatMessage[];
  clear: () => void;
}

/** A ChatView instance can own identity reuse without sharing event ids with another transcript. */
export function createFlattenTreeCache(): FlattenTreeCache {
  const cache = new Map<string, ChatMessage>();
  return {
    flattenTree: (root, options = {}) => flattenTreeWithCache(root, options, cache),
    clear: () => cache.clear(),
  };
}

export function flattenTree(
  root: EventTreeNode | null,
  options: FlattenTreeOptions = {},
): ChatMessage[] {
  return flattenTreeWithCache(root, options, messageCache);
}

function flattenTreeWithCache(
  root: EventTreeNode | null,
  options: FlattenTreeOptions,
  cache: Map<string, ChatMessage>,
): ChatMessage[] {
  if (!root) return [];

  const messages: ChatMessage[] = [];
  collectMessages(root, messages, options, cache);
  return placePersistentInstructionRecordedAtTurnEnds(
    placePersistentJevCandidatesAtInputAnchors(
      placeTurnSummariesAtResponseAnchors(
        placeAssignedCardContextsAtInputAnchors(messages),
      ),
    ),
  );
}

/** 캐시 조회·갱신 후 reference를 반환한다. */
function intern(treeNodeId: string, fresh: ChatMessage, cache: Map<string, ChatMessage>): ChatMessage {
  const cached = cache.get(treeNodeId);
  if (cached && shallowEqualChatMessage(cached, fresh)) {
    return cached;
  }
  cache.set(treeNodeId, fresh);
  return fresh;
}

function collectMessages(
  node: EventTreeNode,
  out: ChatMessage[],
  options: FlattenTreeOptions,
  cache: Map<string, ChatMessage>,
): void {
  // session 루트: pid가 있으면 시스템 메시지로 표시
  if (node.type === "session") {
    const sessionNode = node as SessionNode;
    if (sessionNode.pid != null) {
      const sessionPidId = `${node.id}-pid`;
      const fresh: ChatMessage = {
        id: sessionPidId,
        role: "system",
        content: `Process ID: ${sessionNode.pid}`,
        treeNodeId: node.id,
        treeNodeType: "session",
      };
      out.push(intern(sessionPidId, fresh, cache));
    }
  } else {
    const msg = nodeToMessage(node, options);
    if (msg) {
      // raw-event ChatMessage의 durable ID 전달은 이 경계 하나가 소유한다.
      // 각 switch 분기에 흩어 넣으면 complete/error/compact 같은 렌더 행이
      // 누락되어 legacy turn_summary의 시간축이 불완전해진다.
      msg.eventId = extractNodeEventId(node);
      out.push(intern(msg.treeNodeId, msg, cache));
    }
  }

  for (const child of node.children) {
    collectMessages(child, out, options, cache);
  }
}

function nodeToMessage(node: EventTreeNode, options: FlattenTreeOptions): ChatMessage | null {
  const { t, language } = options.text ?? UNTRANSLATED_TEXT;
  const locale = intlLocale(language);
  switch (node.type) {
    case "user_message": {
      const n = node as UserMessageNode;
      return {
        id: n.id,
        role: "user",
        content: n.content,
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        contextItems: n.context,
        ...mapAttachmentMessageSignals(n),
        agentInfo: n.agentInfo,
        callerInfo: n.callerInfo,
        inputId: n.inputId,
        cacheKeepalive: n.cacheKeepalive,
        cardNotice: n.cardNotice,
        initialInstruction: n.initialInstruction,
      };
    }

    case "system_message": {
      const n = node as SystemMessageNode;
      return {
        id: n.id,
        role: "system_message",
        content: n.content,
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
      };
    }

    case "session_notification": {
      const n = node as SessionNotificationNode;
      return {
        id: n.id,
        role: "notification",
        content: formatRateLimitNotice(
          n.content,
          n.rateLimitType,
          n.resetsAt,
          Date.now(),
          locale,
          t,
          getSystemTimezone(),
        ),
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        deliveryId: n.deliveryId,
        deliveryIntent: n.deliveryIntent,
        source: n.source,
        deliveryDisposition: n.disposition,
      };
    }

    case "intervention": {
      const n = node as InterventionNode;
      // F-9 fix(2026-05-08): callerInfo·agentInfo를 ChatMessage에 forward하여
      // InterventionMessage가 발신자-단위 아바타·이름을 표시하게 한다.
      // Phase A context 정본 (Y-8, atom d7a1ad86 차단): user_message case(L265)와 대칭으로
      // contextItems forward — InterventionMessage가 ContextBlock 렌더링.
      return {
        id: n.id,
        role: "intervention",
        content: n.content,
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        contextItems: n.context,
        agentInfo: n.agentInfo,
        callerInfo: n.callerInfo,
        ...mapAttachmentMessageSignals(n),
        inputId: n.inputId,
        cacheKeepalive: n.cacheKeepalive,
        cardNotice: n.cardNotice,
        initialInstruction: n.initialInstruction,
      };
    }

    case "thinking": {
      const n = node as ThinkingNode;
      return {
        id: n.id,
        role: "assistant",
        content: n.content,
        thinkingContent: n.content,
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        isTruncated: n.isTruncated,
        fullContentEventId: n.fullContentEventId,
        truncation: n.truncation,
      };
    }

    case "text": {
      const n = node as TextNode;
      if (n.content.trim().length === 0) return null;
      return {
        id: n.id,
        role: "assistant",
        content: n.content,
        timestamp: n.timestamp,
        isStreaming: !n.textCompleted,
        treeNodeId: n.id,
        treeNodeType: n.type,
        truncation: n.truncation,
        ...mapAttachmentMessageSignals(n),
      };
    }

    case "tool":
    case "tool_use": {
      const n = node as ToolNode;
      const durationStr = n.durationMs
        ? `(${(n.durationMs / 1000).toFixed(1)}s)`
        : "";
      const status = n.completed
        ? n.isError
          ? "error"
          : ""
        : "running";
      const content = [n.toolName, status, durationStr].filter(Boolean).join("  ");

      return {
        id: n.id,
        role: "tool",
        content,
        timestamp: n.timestamp,
        toolName: n.toolName,
        toolDurationMs: n.durationMs,
        isError: n.isError,
        toolInput: n.toolInput,
        toolInputTruncation: n.inputTruncation,
        toolResult: n.toolResult,
        toolResultTruncation: n.resultTruncation,
        toolTraceId: n.toolTraceId,
        treeNodeId: n.id,
        treeNodeType: n.type,
        isTruncated: n.isTruncated,
        fullContentEventId: n.fullContentEventId,
      };
    }

    case "result": {
      // 표시 계약: result는 Session Complete 중복 캡션과 intervention 중간
      // 진단을 함께 운반한다. 이벤트 트리에는 남기되 채팅에는 투영하지 않는다.
      return null;
    }

    case "error": {
      const message = node.isRetrying ? formatRetryingErrorHistory(node.content, t) : node.content;
      const content = formatRateLimitNotice(message, node.rateLimitType, node.resetsAt, Date.now(), locale, t, getSystemTimezone());
      return {
        id: node.id,
        role: "system",
        content,
        timestamp: node.timestamp,
        isError: node.isError,
        isRetrying: node.isRetrying,
        treeNodeId: node.id,
        treeNodeType: node.type,
      };
    }

    case "compact": {
      return {
        id: node.id,
        role: "system",
        content: node.content || t("shared.chat.compacted"),
        timestamp: node.timestamp,
        treeNodeId: node.id,
        treeNodeType: node.type,
      };
    }

    case "complete": {
      const n = node as CompleteNode;

      return {
        id: node.id,
        role: "system",
        content: turnCompleteLabel(t),
        captionStats: formatTurnCompleteStats({
          usage: n.usage,
          turnCostUsd: n.turnCostUsd,
          sessionCostUsd: n.sessionCostUsd,
          sessionCostPartial: n.sessionCostPartial,
        }, locale, t),
        timestamp: n.timestamp,
        usage: n.usage,
        totalCostUsd: n.totalCostUsd,
        ...(options.includePersistentTurnUsage ? {
          turnCostUsd: n.turnCostUsd,
          sessionCostUsd: n.sessionCostUsd,
          sessionCostPartial: n.sessionCostPartial,
        } : {}),
        ...mapAttachmentMessageSignals(n, true),
        treeNodeId: node.id,
        treeNodeType: node.type,
      };
    }

    case "context_usage": {
      if (!options.includePersistentTurnUsage) return null;
      const n = node as ContextUsageNode;
      return {
        id: n.id,
        role: "system",
        content: "",
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        contextUsageData: n.contextUsageData,
      };
    }

    case "assistant_message": {
      const n = node as AssistantMessageNode;
      return {
        id: n.id,
        role: "assistant",
        content: n.content,
        timestamp: n.timestamp,
        usage: n.usage,
        model: n.model,
        provider: n.provider,
        ui: n.ui,
        truncation: n.truncation,
        ...mapAttachmentMessageSignals(n),
        treeNodeId: n.id,
        treeNodeType: n.type,
      };
    }

    case "away_summary": {
      return {
        id: node.id,
        role: "away_summary",
        content: node.content,
        timestamp: node.timestamp,
        treeNodeId: node.id,
        treeNodeType: node.type,
      };
    }

    case "assigned_card_context": {
      const n = node as AssignedCardContextNode;
      return {
        id: n.id,
        role: "system",
        content: n.capture ? formatAssignedCardContextSnapshot(n.capture.snapshot, t, language) : n.content,
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        preparedInputId: n.preparedInputId,
        assignedCardCount: n.capture?.snapshot.cards.length,
      };
    }

    case "generation_started": {
      const n = node as GenerationStartedNode;
      return { id: n.id, role: "system", content: t("ui.chat.newGeneration"), timestamp: n.timestamp, treeNodeId: n.id, treeNodeType: n.type, contextReset: n.contextReset };
    }

    case "report_timeline": {
      const n = node as ReportTimelineNode;
      if (options.hideCardStatusTimelineRows && n.line.card_id !== null && n.line.status !== "question" && n.line.status !== "report") return null;
      return {
        id: n.id,
        role: "system",
        content: "",
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        reportTimeline: n.line,
      };
    }

    case "report_timeline_question_closed": {
      const n = node as ReportTimelineQuestionClosedNode;
      return {
        id: n.id,
        role: "system",
        content: "",
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        reportTimelineClosures: n.closures,
      };
    }

    case "persistent_jev_candidates": {
      const n = node as PersistentJevCandidatesNode;
      return { id: n.id, role: "system", content: "", timestamp: n.timestamp, treeNodeId: n.id, treeNodeType: n.type, preparedInputId: n.preparedInputId, jevCandidates: n.candidates };
    }

    case "persistent_instruction_recorded": {
      const n = node as PersistentInstructionRecordedNode;
      return {
        id: n.id,
        role: "system",
        content: "",
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        preparedInputId: n.preparedInputId,
        persistentInstructionRecorded: {
          instructions: n.instructions,
          capReached: n.capReached,
        },
      };
    }

    case "turn_summary": {
      const n = node as TurnSummaryNode;
      return {
        id: n.id,
        role: "system",
        content: n.content,
        timestamp: n.timestamp,
        treeNodeId: n.id,
        treeNodeType: n.type,
        summaryFinalResponseEventId: n.finalResponseEventId,
        summaryParentEventId: n.summaryParentEventId,
      };
    }

    case "input_request": {
      const n = node as InputRequestNodeDef;
      const firstQuestion = n.questions[0]?.question ?? t("shared.chat.inputRequest");
      return {
        id: n.id,
        role: "input_request",
        content: firstQuestion,
        timestamp: n.timestamp,
        questions: n.questions,
        requestId: n.requestId,
        responded: n.responded,
        expired: n.expired,
        receivedAt: n.receivedAt,
        timeoutSec: n.timeoutSec,
        treeNodeId: n.id,
        treeNodeType: n.type,
      };
    }

    case "tool_approval": {
      const n = node as ToolApprovalNodeDef;
      return {
        id: n.id,
        role: "tool_approval",
        content: n.toolName,
        timestamp: n.timestamp,
        toolName: n.toolName,
        toolInput: n.toolInput,
        toolResult: n.agentName,
        approvalId: n.approvalId,
        approvalDecision: n.approved ? "approved" : n.rejected ? "rejected" : undefined,
        approvalResolved: n.resolved,
        approvalMessage: n.message,
        treeNodeId: n.id,
        treeNodeType: n.type,
      };
    }

    default:
      return null;
  }
}
