import type { ContextItem, EventTruncation } from "@soulstream/wire-schema";
import { intlLocale, type Language, type Translate } from "@soulstream/i18n";
import type {
  EventTreeNode,
  ToolNode,
  CompleteNode,
  ContextUsageNode,
  UserMessageNode,
  SessionNotificationNode,
  AssistantMessageNode,
  InputRequestNodeDef,
  InputRequestQuestion,
  ErrorNode,
  GenerationStartedNode,
  PersistentInstructionRecordedNode,
  PersistentInstructionRecordedData,
} from "@shared/types";
import type { ReportTimelineQuestionClosed, ReportTimelineRowLine } from "@soulstream/wire-schema/persistent-report";
import {
  mapAttachmentMessageSignals,
  sameAttachmentMessageSignals,
  type AttachmentMessageSignalFields,
} from "./attachment-event-signals";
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
export interface ChatMessage extends
  AttachmentMessageSignalFields,
  Pick<UserMessageNode, "agentInfo" | "callerInfo" | "inputId" | "cacheKeepalive" | "cardNotice" | "initialInstruction">,
  Pick<CompleteNode, "usage" | "totalCostUsd" | "turnCostUsd" | "sessionCostUsd" | "sessionCostPartial">,
  Pick<ToolNode, "isError" | "durationMs" | "toolResult" | "toolTraceId" | "isTruncated" | "fullContentEventId">,
  Pick<AssistantMessageNode, "model" | "provider" | "ui">,
  Pick<InputRequestNodeDef, "responded" | "expired" | "receivedAt" | "timeoutSec">,
  Pick<ErrorNode, "isRetrying">,
  Pick<GenerationStartedNode, "contextReset">,
  Pick<PersistentInstructionRecordedNode, "preparedInputId"> {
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
  timestamp?: number;
  /** thinking 전용: 접기 토글에 표시할 내면 사고 텍스트 */
  thinkingContent?: string;
  /** tool 전용 */
  toolName?: string;
  toolDurationMs?: number;
  /** tool 전용: 도구 입력 파라미터 */
  toolInput?: Record<string, unknown> | string;
  /** text/thinking 전용: 스트리밍 중 여부 */
  isStreaming?: boolean;
  /** 원본 트리 노드 ID (클릭 시 Detail 연동용) */
  treeNodeId: string;
  treeNodeType: string;
  truncation?: EventTruncation;
  toolInputTruncation?: EventTruncation;
  toolResultTruncation?: EventTruncation;
  /** input_request 전용: 질문 목록 */
  questions?: InputRequestQuestion[];
  /** input_request 전용: 요청 ID */
  requestId?: string;
  /** tool_approval 전용 */
  approvalId?: string;
  approvalDecision?: "approved" | "rejected";
  approvalResolved?: boolean;
  approvalMessage?: string;
  /** user_message 전용: 구조화된 맥락 항목 배열 */
  contextItems?: ContextItem[];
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
  /** assigned_card_context 전용 capture 시점의 카드 수. */
  assignedCardCount?: number;
  /** persistent_jev_candidates 전용 후보 표시값. */
  jevCandidates?: import("./persistent-jev-candidates").PersistentJevCandidate[];
  atomMatches?: import("./persistent-jev-candidates").AtomMatch[];
  /** persistent_instruction_recorded 전용 캡션 표시값. */
  persistentInstructionRecorded?: PersistentInstructionRecordedData;
}

const sharedState = createFlattenState();
const eventTrees = new WeakSet<EventTreeNode>();

/**
 * 이벤트 처리기만 고치는 트리임을 알린다. 이런 트리는 바뀐 자리만 다시 투영하고,
 * 알리지 않은 트리는 어느 칸이 바뀌었는지 알 수 없어 매번 전부 투영한다.
 */
export function trackEventTree(root: EventTreeNode | null): void {
  if (root) eventTrees.add(root);
}

/** 캐시를 비운다. 세션 전환 시 호출. */
export function clearFlattenTreeCache(): void {
  resetFlattenState(sharedState);
}

const REFERENCE_COMPARED_FIELDS = [
  "id", "role", "content", "captionStats", "contextUsageData",
  "turnCostUsd", "sessionCostUsd", "sessionCostPartial", "turnUsageCaption", "turnSummaryCaption",
  "timestamp", "thinkingContent", "toolName", "toolDurationMs", "isError",
  "toolInput", "toolResult", "toolTraceId", "isStreaming", "usage", "totalCostUsd", "durationMs",
  "treeNodeId", "treeNodeType", "model", "provider", "ui", "isTruncated", "fullContentEventId",
  "questions", "requestId", "responded", "expired", "receivedAt", "timeoutSec",
  "approvalId", "approvalDecision", "approvalResolved", "approvalMessage",
  "contextItems", "agentInfo", "callerInfo", "manuscriptAgentMessages", "eventId",
  "summaryFinalResponseEventId", "summaryParentEventId", "inputId",
  "cacheKeepalive", "cardNotice", "initialInstruction", "contextReset",
  "preparedInputId", "assignedCardCount", "jevCandidates", "atomMatches",
] as const satisfies readonly (keyof ChatMessage)[];

function shallowEqualChatMessage(a: ChatMessage, b: ChatMessage): boolean {
  return REFERENCE_COMPARED_FIELDS.every((field) => a[field] === b[field])
    && sameEventTruncation(a.truncation, b.truncation)
    && sameEventTruncation(a.toolInputTruncation, b.toolInputTruncation)
    && sameEventTruncation(a.toolResultTruncation, b.toolResultTruncation)
    && sameInstructionRecord(a.persistentInstructionRecorded, b.persistentInstructionRecorded)
    && sameAttachmentMessageSignals(a, b);
}

function sameInstructionRecord(
  a: PersistentInstructionRecordedData | undefined,
  b: PersistentInstructionRecordedData | undefined,
): boolean {
  if (a === b) return true;
  return a !== undefined && b !== undefined
    && a.instructions === b.instructions
    && a.capReached === b.capReached;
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
  const state = createFlattenState();
  return {
    flattenTree: (root, options = {}) => flattenTreeWithState(root, options, state),
    clear: () => resetFlattenState(state),
  };
}

/** 이벤트 트리를 ChatMessage 목록으로 바꾼다. 같은 트리를 다시 부르면 바뀐 자리만 새로 만든다. */
export function flattenTree(
  root: EventTreeNode | null,
  options: FlattenTreeOptions = {},
): ChatMessage[] {
  return flattenTreeWithState(root, options, sharedState);
}

interface FlattenState {
  messageById: Map<string, ChatMessage>;
  projections: WeakMap<EventTreeNode, Projection>;
}

interface Projection {
  settings: readonly unknown[];
  slots: Slot[];
  messages: ChatMessage[];
}

interface Slot {
  node: EventTreeNode;
  content: string;
  completed: boolean;
  volatile: boolean;
  end: number;
}

function createFlattenState(): FlattenState {
  return { messageById: new Map(), projections: new WeakMap() };
}

function resetFlattenState(state: FlattenState): void {
  state.messageById.clear();
  state.projections = new WeakMap();
}

function flattenTreeWithState(
  root: EventTreeNode | null,
  options: FlattenTreeOptions,
  state: FlattenState,
): ChatMessage[] {
  if (!root) return [];

  return placePersistentInstructionRecordedAtTurnEnds(
    placePersistentJevCandidatesAtInputAnchors(
      placeTurnSummariesAtResponseAnchors(
        placeAssignedCardContextsAtInputAnchors(collectTree(root, options, state)),
      ),
    ),
  );
}

function collectTree(root: EventTreeNode, options: FlattenTreeOptions, state: FlattenState): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (!eventTrees.has(root)) {
    collectMessages(root, messages, options, state.messageById);
    return messages;
  }
  collectOwnMessage(root, messages, options, state.messageById);
  return messages.concat(projectChildren(root, options, state));
}

function projectChildren(root: EventTreeNode, options: FlattenTreeOptions, state: FlattenState): ChatMessage[] {
  const settings = [
    options.includePersistentTurnUsage,
    options.hideCardStatusTimelineRows,
    options.text?.t,
    options.text?.language,
  ];
  let projection = state.projections.get(root);
  if (!projection || projection.settings.some((value, index) => value !== settings[index])) {
    projection = { settings, slots: [], messages: [] };
    state.projections.set(root, projection);
  }
  const { slots, messages } = projection;
  const { children } = root;

  let kept = 0;
  for (const limit = Math.min(slots.length, children.length); kept < limit; kept += 1) {
    const slot = slots[kept]!;
    const node = children[kept]!;
    if (slot.node !== node) break;
    if (isUnchanged(slot, node)) continue;
    const start = slots[kept - 1]?.end ?? 0;
    const fresh: ChatMessage[] = [];
    collectMessages(node, fresh, options, state.messageById);
    if (fresh.length !== slot.end - start) break;
    fresh.forEach((message, offset) => { messages[start + offset] = message; });
    slots[kept] = slotOf(node, slot.end);
  }

  slots.length = kept;
  messages.length = slots[kept - 1]?.end ?? 0;
  for (let index = kept; index < children.length; index += 1) {
    collectMessages(children[index]!, messages, options, state.messageById);
    slots.push(slotOf(children[index]!, messages.length));
  }
  return messages;
}

function slotOf(node: EventTreeNode, end: number): Slot {
  return { node, content: node.content, completed: node.completed, volatile: changesWithoutTrace(node), end };
}

function isUnchanged(slot: Slot, node: EventTreeNode): boolean {
  return !slot.volatile
    && slot.content === node.content
    && slot.completed === node.completed
    && node.children.length === 0;
}

/** content와 completed가 그대로여도 출력이 달라질 수 있는 노드. 매번 다시 만든다. */
function changesWithoutTrace(node: EventTreeNode): boolean {
  switch (node.type) {
    case "text": return node.eventId === undefined;
    case "input_request": return !node.responded;
    case "error":
    case "session_notification": return node.resetsAt !== undefined;
    default: return false;
  }
}

/** 캐시 조회·갱신 후 reference를 반환한다. 같은 내용이면 React.memo가 재렌더를 건너뛰도록 이전 객체를 쓴다. */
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
  collectOwnMessage(node, out, options, cache);
  for (const child of node.children) {
    collectMessages(child, out, options, cache);
  }
}

function collectOwnMessage(
  node: EventTreeNode,
  out: ChatMessage[],
  options: FlattenTreeOptions,
  cache: Map<string, ChatMessage>,
): void {
  // session 루트: pid가 있으면 시스템 메시지로 표시
  if (node.type === "session") {
    if (node.pid != null) {
      const sessionPidId = `${node.id}-pid`;
      const fresh: ChatMessage = {
        id: sessionPidId,
        role: "system",
        content: `Process ID: ${node.pid}`,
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
}

function toMessage(
  node: EventTreeNode,
  role: ChatMessage["role"],
  content: string,
  fields?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id: node.id,
    role,
    content,
    timestamp: node.timestamp,
    treeNodeId: node.id,
    treeNodeType: node.type,
    ...fields,
  };
}

function nodeToMessage(node: EventTreeNode, options: FlattenTreeOptions): ChatMessage | null {
  const { t, language } = options.text ?? UNTRANSLATED_TEXT;
  const locale = intlLocale(language);
  const withRateLimit = (message: string, limit: { rateLimitType?: string; resetsAt?: string }) =>
    formatRateLimitNotice(message, limit.rateLimitType, limit.resetsAt, Date.now(), locale, t, getSystemTimezone());

  switch (node.type) {
    case "user_message":
    case "intervention":
      return toMessage(node, node.type === "user_message" ? "user" : "intervention", node.content, {
        contextItems: node.context,
        ...mapAttachmentMessageSignals(node),
        agentInfo: node.agentInfo,
        callerInfo: node.callerInfo,
        inputId: node.inputId,
        cacheKeepalive: node.cacheKeepalive,
        cardNotice: node.cardNotice,
        initialInstruction: node.initialInstruction,
      });

    case "system_message":
    case "away_summary":
      return toMessage(node, node.type, node.content);

    case "session_notification":
      return toMessage(node, "notification", withRateLimit(node.content, node), {
        deliveryId: node.deliveryId,
        deliveryIntent: node.deliveryIntent,
        source: node.source,
        deliveryDisposition: node.disposition,
      });

    case "thinking":
      return toMessage(node, "assistant", node.content, {
        thinkingContent: node.content,
        isTruncated: node.isTruncated,
        fullContentEventId: node.fullContentEventId,
        truncation: node.truncation,
      });

    case "text":
      if (node.content.trim().length === 0) return null;
      return toMessage(node, "assistant", node.content, {
        isStreaming: !node.textCompleted,
        truncation: node.truncation,
        ...mapAttachmentMessageSignals(node),
      });

    case "tool":
    case "tool_use": {
      const durationStr = node.durationMs ? `(${(node.durationMs / 1000).toFixed(1)}s)` : "";
      const status = node.completed ? (node.isError ? "error" : "") : "running";
      const content = [node.toolName, status, durationStr].filter(Boolean).join("  ");

      return toMessage(node, "tool", content, {
        toolName: node.toolName,
        toolDurationMs: node.durationMs,
        isError: node.isError,
        toolInput: node.toolInput,
        toolInputTruncation: node.inputTruncation,
        toolResult: node.toolResult,
        toolResultTruncation: node.resultTruncation,
        toolTraceId: node.toolTraceId,
        isTruncated: node.isTruncated,
        fullContentEventId: node.fullContentEventId,
      });
    }

    case "result":
      // 표시 계약: result는 Session Complete 중복 캡션과 intervention 중간
      // 진단을 함께 운반한다. 이벤트 트리에는 남기되 채팅에는 투영하지 않는다.
      return null;

    case "error": {
      const message = node.isRetrying ? formatRetryingErrorHistory(node.content, t) : node.content;
      return toMessage(node, "system", withRateLimit(message, node), {
        isError: node.isError,
        isRetrying: node.isRetrying,
      });
    }

    case "compact":
      return toMessage(node, "system", node.content || t("shared.chat.compacted"));

    case "complete": {
      const cost = {
        turnCostUsd: node.turnCostUsd,
        sessionCostUsd: node.sessionCostUsd,
        sessionCostPartial: node.sessionCostPartial,
      };
      return toMessage(node, "system", turnCompleteLabel(t), {
        captionStats: formatTurnCompleteStats({ usage: node.usage, ...cost }, locale, t),
        usage: node.usage,
        totalCostUsd: node.totalCostUsd,
        ...(options.includePersistentTurnUsage ? cost : {}),
        ...mapAttachmentMessageSignals(node, true),
      });
    }

    case "context_usage":
      if (!options.includePersistentTurnUsage) return null;
      return toMessage(node, "system", "", { contextUsageData: node.contextUsageData });

    case "assistant_message":
      return toMessage(node, "assistant", node.content, {
        usage: node.usage,
        model: node.model,
        provider: node.provider,
        ui: node.ui,
        truncation: node.truncation,
        ...mapAttachmentMessageSignals(node),
      });

    case "assigned_card_context":
      return toMessage(
        node,
        "system",
        node.capture ? formatAssignedCardContextSnapshot(node.capture.snapshot, t, language) : node.content,
        {
          preparedInputId: node.preparedInputId,
          assignedCardCount: node.capture?.snapshot.cards.length,
        },
      );

    case "generation_started":
      return toMessage(node, "system", t("ui.chat.newGeneration"), { contextReset: node.contextReset });

    case "report_timeline":
      if (options.hideCardStatusTimelineRows && node.line.card_id !== null && node.line.status !== "question" && node.line.status !== "report") return null;
      return toMessage(node, "system", "", { reportTimeline: node.line });

    case "report_timeline_question_closed":
      return toMessage(node, "system", "", { reportTimelineClosures: node.closures });

    case "personal_atom_matches":
      return toMessage(node, "system", "", { preparedInputId: node.preparedInputId, atomMatches: node.matches });

    case "persistent_jev_candidates":
      return toMessage(node, "system", "", {
        preparedInputId: node.preparedInputId,
        jevCandidates: node.candidates,
      });

    case "persistent_instruction_recorded":
      return toMessage(node, "system", "", {
        preparedInputId: node.preparedInputId,
        persistentInstructionRecorded: {
          instructions: node.instructions,
          capReached: node.capReached,
        },
      });

    case "turn_summary":
      return toMessage(node, "system", node.content, {
        summaryFinalResponseEventId: node.finalResponseEventId,
        summaryParentEventId: node.summaryParentEventId,
      });

    case "input_request":
      return toMessage(node, "input_request", node.questions[0]?.question ?? t("shared.chat.inputRequest"), {
        questions: node.questions,
        requestId: node.requestId,
        responded: node.responded,
        expired: node.expired,
        receivedAt: node.receivedAt,
        timeoutSec: node.timeoutSec,
      });

    case "tool_approval":
      return toMessage(node, "tool_approval", node.toolName, {
        toolName: node.toolName,
        toolInput: node.toolInput,
        toolResult: node.agentName,
        approvalId: node.approvalId,
        approvalDecision: node.approved ? "approved" : node.rejected ? "rejected" : undefined,
        approvalResolved: node.resolved,
        approvalMessage: node.message,
      });

    default:
      return null;
  }
}
