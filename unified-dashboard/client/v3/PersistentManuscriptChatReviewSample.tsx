import { useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveLanguage } from "@soulstream/i18n";
import type { PersistentTurnUsageMode } from "../../../packages/wire-schema/src/persistent_session_settings";
import { ChatAttachmentLoaderProvider, ChatView, NoticeInputLinesProvider, ReportTimelineRowProvider, useDashboardStore, type ChatAttachmentItem, type ChatAttachmentLoader } from "@seosoyoung/soul-ui";
import { ChatMessageItem } from "@seosoyoung/soul-ui/components/chat/ChatMessageItem";
import { useChatTypography } from "@seosoyoung/soul-ui/components/chat/useChatTypography";
import { ClaudeRuntimeSchedulesPanel } from "@seosoyoung/soul-ui/components/ClaudeRuntimeSchedulesPanel";
import type { ClaudeRuntimeView } from "@seosoyoung/soul-ui/lib/claude-runtime-projection";
import { getSessionResetState } from "@seosoyoung/soul-ui/stores/slices/_session-reset";
import { flattenTree, type ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import type { SoulSSEEvent } from "@seosoyoung/soul-ui/shared/types";
import { NOTICE_INPUT_REVIEW_EVENTS } from "./NoticeInputReviewSample";
import { ReportTimelineRow } from "./ReportTimelineRow";

const REVIEW_SESSION = "components-review-manuscript";
const PAS_8309_IMAGE_URLS = [
  new URL("./review-assets/pas-settings-1.svg?no-inline", import.meta.url).href,
  new URL("./review-assets/pas-settings-2.svg?no-inline", import.meta.url).href,
];
const PAS_8309_ATTACHMENT_PATHS = [
  "/srv/soulstream/incoming/review-sample/pas-settings-1.png",
  "/srv/soulstream/incoming/review-sample/pas-settings-2.png",
];
const PAS_251_LANDSCAPE_ATTACHMENT_PATHS = [
  "/srv/soulstream/incoming/review-sample/IMG_0168.jpg",
  "/srv/soulstream/incoming/review-sample/IMG_0169.jpg",
];
// 표본 첨부는 운영 첨부 대신 같은 출처의 번들 raster 그림으로 그린다.
// 이미지 격자는 raster MIME만 받으므로 SVG가 아닌 png를 쓴다.
const REVIEW_ATTACHMENT_IMAGE_URLS: Record<string, string> = {
  [PAS_8309_ATTACHMENT_PATHS[0]!]: new URL("./review-assets/pas-settings-1.png?no-inline", import.meta.url).href,
  [PAS_251_LANDSCAPE_ATTACHMENT_PATHS[0]!]: new URL("./review-assets/img-0168.png?no-inline", import.meta.url).href,
  [PAS_251_LANDSCAPE_ATTACHMENT_PATHS[1]!]: new URL("./review-assets/img-0169.png?no-inline", import.meta.url).href,
};
/** 표본 이벤트(16, 36)가 실은 첨부 경로. 다른 이벤트는 빈 목록으로 둔다. */
const REVIEW_ATTACHMENT_PATHS_BY_EVENT: Record<number, string[]> = {
  16: [PAS_8309_ATTACHMENT_PATHS[0]!, ...PAS_251_LANDSCAPE_ATTACHMENT_PATHS, "/notes/review.txt"],
  36: [PAS_8309_ATTACHMENT_PATHS[0]!],
};

function reviewAttachmentItem(path: string): ChatAttachmentItem {
  const name = path.split("/").filter(Boolean).at(-1) ?? path;
  const imageUrl = REVIEW_ATTACHMENT_IMAGE_URLS[path];
  const image = imageUrl !== undefined;
  return {
    key: `review-attachment:${path}`,
    name,
    mimeType: image ? "image/png" : "text/plain",
    byteSize: null,
    previewKind: image ? "image" : "info",
    availability: "ready",
    previewUrl: image ? imageUrl : null,
    originalUrl: image ? imageUrl : null,
    legacySources: [],
    source: {
      kind: "asset",
      attachmentId: `review-attachment:${path}`,
      context: { type: "session", id: REVIEW_SESSION },
    },
  };
}

/** 모듈 범위의 안정 참조. 효과 의존성이 바뀌어 다시 요청하지 않는다. */
const reviewAttachmentLoader: ChatAttachmentLoader = async ({ eventId }) =>
  (REVIEW_ATTACHMENT_PATHS_BY_EVENT[eventId] ?? []).map(reviewAttachmentItem);
const PAS_REVIEW_COMPLETION_DELIVERY_ID = "00000000-0000-4000-8000-000000002251";
const PAS_REVIEW_FOLLOWUP_DELIVERY_ID = "00000000-0000-4000-8000-000000002252";
const PAS_REVIEW_AGENT_INPUT_ID = "pas251-projection-agent-report";
const PAS_REVIEW_HUMAN_INPUT_ID = "pas251-projection-human-image";
const PAS_REVIEW_ASSISTANT_RESPONSE = "PAS 응답: 첨부 이미지를 확인했습니다.";
const NARRATION_REVIEW_INPUT_ID = "pas-narration-review-input";
const ARGON_REVIEW_EMPTY_STREAM_IDS = Array.from({ length: 5 }, (_, index) => "argon-empty-" + (index + 1));
const ARGON_REVIEW_EMPTY_TEXT_NODE_IDS = ARGON_REVIEW_EMPTY_STREAM_IDS.map(id => "text-" + id);
const ARGON_REVIEW_RESPONSE_STREAM_ID = "argon-review-response";
const ARGON_REVIEW_RESPONSE = "Argon의 정상 응답입니다. 원문을 보존합니다 ✨";
const ARGON_REVIEW_COMPLETE_TOTAL_COST = 0.385;
const REVIEW_RUNTIME: ClaudeRuntimeView = {
  updatedAt: 0,
  tasks: {},
  notifications: {},
  remoteTriggers: {},
  schedules: {
    "review-schedule-1": {
      scheduleId: "review-schedule-1",
      kind: "cron",
      status: "active",
      cronExpression: "0 9 * * *",
      nextRunAt: "2026-10-22T00:00:00.000Z",
    },
  },
};

export const DEFAULT_CHAT_REVIEW_COLUMN_CLASS_NAME = "w-full max-w-[520px] bg-background";
export const MANUSCRIPT_CHAT_REVIEW_COLUMN_CLASS_NAME = "w-full lg:w-[568px] shrink-0 bg-[var(--persistent-session-paper)] p-6 overflow-hidden";

function makeMessage(role: ChatMessage["role"], id: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    role,
    content: "",
    treeNodeId: `review-${id}`,
    treeNodeType: role,
    ...extra,
  } as ChatMessage;
}

const messages: ChatMessage[] = [
  makeMessage("assistant", "long-answer", {
    content: "이 결과는 입력과 첨부를 같은 전송 경로로 처리합니다.\n\n한글 문장이 긴 경우에도 낱말 중간을 먼저 나누지 않고, 열 폭을 넘어가는 긴 문자열은 화면 안에서 접습니다. 다음 문단도 기존 Markdown 렌더러가 같은 글자 설정으로 보여 줍니다.",
  }),
  makeMessage("assistant", "streaming", {
    content: "지금은 응답을 이어 쓰고 있습니다.",
    isStreaming: true,
  }),
  makeMessage("system", "default-complete", {
    content: "턴 완료",
    treeNodeType: "complete",
    usage: { input_tokens: 6, cache_read_input_tokens: 645_361, output_tokens: 6_139 },
    totalCostUsd: 0.62,
    captionStats: "입력 645,367 (캐시 645,361) · 출력 6,139 · 정가 $0.62 (세션 $17.91)",
  }),
  makeMessage("user", "user-message", {
    content: "내 입력은 오른쪽에 놓입니다.\n줄바꿈과 긴 한글 단어도 보존합니다.",
  }),
  makeMessage("intervention", "intervention", {
    content: "실행 중인 작업에 보낸 개입 메시지입니다.",
  }),
  makeMessage("user", "attachments", {
    content: "첨부 이미지와 파일 링크입니다.\n\n![샘플 이미지](/icon-192.png)\n\n[검수 메모.pdf 열기](https://example.com/review-note.pdf)",
  }),
  makeMessage("tool_approval", "approval", {
    content: "파일을 수정하기 전에 승인이 필요합니다.",
    approvalId: "components-review-approval",
    approvalResolved: false,
  }),
  makeMessage("tool", "tool", {
    content: "Read · packages/soul-ui/src/components/chat/ChatView.tsx",
    toolName: "Read",
  }),
  makeMessage("system", "error", {
    content: "응답 연결이 끊겼습니다. 다시 시도할 수 있습니다.",
    treeNodeType: "error",
    isError: true,
  }),
  makeMessage("system", "jev", {
    content: "",
    treeNodeType: "persistent_jev_candidates",
    jevCandidates: [{
      label: "#412",
      line: "입력과 같은 대화 아래에 표시되는 Jev 후보",
      score: 2,
    }],
  }),
  makeMessage("system", "generation", {
    content: "",
    treeNodeType: "generation_started",
  }),
];

/** The review route borrows only session state, then restores it on departure.
 * Maps keep other sessions' changes; preferences are never snapshotted. */
function ManuscriptColumn() {
  const [ready, setReady] = useState(false);
  const [turnUsageMode, setTurnUsageMode] = useState<PersistentTurnUsageMode>("collapsed");
  const [showWorkDetails, setShowWorkDetails] = useState(false);
  useLayoutEffect(() => {
    const store = useDashboardStore.getState();
    const saved = Object.fromEntries(
      [...Object.keys(getSessionResetState()), "activeSessionSummary"].map(key => [key, store[key as keyof typeof store]]),
    );
    const savedDraft = store.drafts[REVIEW_SESSION];
    const savedPending = store.pendingChatSends[REVIEW_SESSION];
    const savedSuggestion = store.lastPromptSuggestions[REVIEW_SESSION];
    store.setActiveSession(REVIEW_SESSION);
    store.setActiveSessionSummary({
      agentSessionId: REVIEW_SESSION, status: "completed", sessionType: "claude", backend: "claude", eventCount: 10,
      nodeId: "node-m",
      createdAt: "2026-10-06T00:00:00Z", updatedAt: "2026-10-06T00:00:00Z",
    });
    useDashboardStore.setState({ claudeRuntime: REVIEW_RUNTIME });
    store.setPersistentSessionDisplaySettings(REVIEW_SESSION, {
      show_generation_separator: true,
      show_jev_candidates: true,
      show_character: true,
      animate_character: true,
      turn_usage_mode: "collapsed",
      show_work_details: false,
    });
    const events = [
      { type: "assistant_message", content: "첫 줄부터 흐리지 않고 읽을 수 있습니다.\n\n대화 글자는 운영의 설정을 따릅니다." },
      { type: "user_message", user: "User", text: "긴 내 발언은 왼쪽에 여백을 남깁니다. 여러 줄로 이어지는 글도 오른쪽 끝을 유지하고, 목록과 코드와 첨부는 내용 폭으로 정렬합니다.\n첫째 줄\n둘째 줄\n\n첫 문단입니다.\n\n둘째 문단입니다." },
      { type: "assistant_message", content: "- 문단과 목록의 행간은 같습니다\n- 본문은 1.6배입니다\n\n| 항목 | 값 |\n| --- | --- |\n| 행간 | 1.6 |" },
      { type: "tool_approval_requested", approval_id: "review-approval", tool_use_id: "review-tool", tool_name: "Edit", tool_input: { file_path: "review.txt" }, timestamp: 0 },
      { type: "complete", result: "가격만 있는 응답", turn_cost_usd: 2.4 },
      { type: "complete", result: "토큰만 있는 응답", usage: { input_tokens: 8, output_tokens: 2 } },
      { type: "complete", result: "표시할 사용량이 없는 응답" },
      { type: "generation_started", timestamp: 0 },
      { type: "context_usage", used_tokens: 500, max_tokens: 1_000, percent: 50 },
      { type: "error", message: "응답 연결이 끊겼습니다." },
      { type: "context_usage", used_tokens: 900, max_tokens: 1_000, percent: 90 },
      { type: "complete", result: "연속 첫 번째 턴", usage: { input_tokens: 900, output_tokens: 30 }, turn_cost_usd: 1.1 },
      { type: "complete", result: "연속 두 번째 턴", usage: { input_tokens: 40, output_tokens: 20 }, turn_cost_usd: 0.2 },
      { type: "intervention_sent", user: "User", text: "실행 중 보낸 발언도 같은 여백을 유지합니다." },
      {
        type: "assistant_message",
        content: `첫 번째 iPhone PAS 시안입니다.\n\n![PAS 설정 시안 1](${PAS_8309_IMAGE_URLS[0]})\n\n설정 화면에서 항목을 선택한 뒤의 시안입니다.\n\n![PAS 설정 시안 2](${PAS_8309_IMAGE_URLS[1]})`,
      },
      {
        type: "user_message",
        user: "User",
        text: "구조화 이미지 첨부입니다.\n\n${PAS_8309_ATTACHMENT_PATHS[0]}\n${PAS_251_LANDSCAPE_ATTACHMENT_PATHS[0]}\n${PAS_251_LANDSCAPE_ATTACHMENT_PATHS[1]}\n/notes/review.txt",
        attachments: [PAS_8309_ATTACHMENT_PATHS[0], ...PAS_251_LANDSCAPE_ATTACHMENT_PATHS, "/notes/review.txt"],
        node_id: "node-m",
      },
      { type: "user_message", user: "User", text: "첨부 이미지와 파일 링크입니다.\n\n- 첫째 메모\n- 둘째 메모\n\n```ts\nconst manuscript = true;\n```\n\n| 항목 | 값 |\n| --- | --- |\n| 모양 | 원고형 |\n\n![샘플 이미지](/icon-192.png)\n\n[검수 메모.pdf](https://example.com/review-note.pdf)", context: [{ key: "review-context", label: "검수 컨텍스트", content: "카드 #526 작업 세부 표시 확인" }] },
      { type: "assistant_message", content: "마지막 문장 아래에도 여유가 있습니다." },
      { type: "context_usage", used_tokens: 645_367, max_tokens: 1_024_000, percent: 63, estimated: true },
      { type: "complete", result: "응답 완료", usage: { input_tokens: 6, cache_read_input_tokens: 645_361, output_tokens: 6_139 }, total_cost_usd: 0.62, turn_cost_usd: 0.62, session_cost_usd: 17.91 },
      { type: "context_usage", used_tokens: 750, max_tokens: 1_000, percent: 75 },
      {
        type: "turn_summary",
        content: "마지막 응답의 요약입니다.",
        turn_start_event_id: 15,
        final_response_event_id: 16,
        parent_event_id: 16,
        model: "claude",
        latency_ms: 50,
        attempts: 1,
        timestamp: 1,
      },
      { type: "user_message", user: "User", text: "새 요청 원문입니다.", input_id: "empty-assigned-cards" },
      {
        type: "debug",
        kind: "assigned_card_context_snapshot",
        content: "담당 카드 없음",
        timestamp: 1,
        capture: {
          source: "prepared_model_input",
          sessionId: REVIEW_SESSION,
          registrationId: "review-registration",
          executionCommandId: "review-command",
          inputId: "empty-assigned-cards",
          identityMissing: false,
          snapshot: {
            total: 0,
            omitted: 0,
            capturedAt: "2026-10-06T00:00:00Z",
            cards: [],
          },
        },
      },
      { type: "user_message", text: "다른 세션의 첫 위임 보고입니다.", caller_info: { source: "agent", agent_node: "node-m", agent_id: "agent-q", agent_name: "라온빈" } },
      { type: "intervention_sent", user: "agent-q", text: "다른 세션이 보낸 개입입니다.", caller_info: { source: "agent", agent_node: "node-m", agent_id: "agent-q", agent_name: "라온빈" } },
      { type: "user_message", text: "다른 세션의 세 번째 메시지입니다.", caller_info: { source: "agent", agent_node: "node-m", agent_id: "agent-q", agent_name: "라온빈" } },
      { type: "user_message", text: "사람이 보낸 발언은 그대로 보입니다.", caller_info: { source: "browser", user_id: "director@example.com", display_name: "디렉터님" } },
      { type: "assistant_message", content: "새마음 응답도 지금처럼 보입니다." },
      { type: "intervention_sent", user: "Soulstream", text: "백그라운드 작업이 끝났습니다.", caller_info: { source: "system", display_name: "Soulstream" } },
      { type: "intervention_sent", user: "agent-q", text: "마지막 agent 묶음의 첫 메시지입니다.", caller_info: { source: "agent", agent_node: "node-m", agent_id: "agent-q", agent_name: "라온빈" } },
      { type: "user_message", text: "마지막 agent 묶음의 두 번째 메시지입니다.", caller_info: { source: "agent", agent_node: "node-m", agent_id: "agent-q", agent_name: "라온빈" } },
      {
        type: "session_notification",
        delivery_id: PAS_REVIEW_COMPLETION_DELIVERY_ID,
        delivery_intent: "completion_notification",
        source: "review-sample-producer",
        text: "PAS 완료 알림입니다.",
        disposition: "queued",
        timestamp: 0,
      },
      {
        type: "session_notification",
        delivery_id: PAS_REVIEW_FOLLOWUP_DELIVERY_ID,
        delivery_intent: "runtime_followup",
        source: "review-sample-producer",
        text: "PAS 런타임 후속 알림입니다.",
        disposition: "auto_resume",
        timestamp: 0,
      },
      {
        type: "user_message",
        input_id: PAS_REVIEW_AGENT_INPUT_ID,
        user: "review-agent",
        text: "위임 에이전트 검수 보고입니다.",
        caller_info: {
          source: "agent",
          agent_node: "node-m",
          agent_id: "review-agent",
          agent_name: "검수 에이전트",
        },
      },
      {
        type: "user_message",
        input_id: PAS_REVIEW_HUMAN_INPUT_ID,
        user: "User",
        text: "첨부 이미지를 확인해주세요.",
        attachments: [PAS_8309_ATTACHMENT_PATHS[0]],
        node_id: "node-m",
        caller_info: { source: "browser", user_id: "director@example.com", display_name: "디렉터님" },
      },
      { type: "assistant_message", content: PAS_REVIEW_ASSISTANT_RESPONSE },
      { type: "user_message", user: "User", text: "진행 안내와 완료 답변을 확인해줘.", input_id: NARRATION_REVIEW_INPUT_ID },
      { type: "thinking", thinking: "두 타임라인의 표시를 확인했습니다." },
      { type: "assistant_message", content: "두 건을 나눠 맡깁니다." },
      { type: "tool_start", tool_use_id: "review-read-a", tool_name: "Read", tool_input: { file_path: "packages/soul-ui/src/components/chat/ChatView.tsx" } },
      { type: "tool_result", tool_use_id: "review-read-a", tool_name: "Read", result: "현재 타임라인을 확인했습니다." },
      { type: "tool_start", tool_use_id: "review-read-b", tool_name: "Read", tool_input: { file_path: "soul-app/src/components/chat/ChatEventList.tsx" } },
      { type: "tool_result", tool_use_id: "review-read-b", tool_name: "Read", result: "앱 타임라인을 확인했습니다." },
      { type: "assistant_message", content: "두 경로의 순서와 표시를 확인했습니다." },
      { type: "user_message", user: "User", text: "#526 카드를 확인해줘.", input_id: "review-assigned-card-input" },
      {
        type: "debug",
        kind: "assigned_card_context_snapshot",
        content: "담당 카드 상황 요약",
        timestamp: 1,
        capture: {
          source: "prepared_model_input",
          sessionId: REVIEW_SESSION,
          registrationId: "review-registration",
          executionCommandId: "review-command",
          inputId: "review-assigned-card-input",
          identityMissing: false,
          snapshot: {
            total: 1,
            omitted: 0,
            capturedAt: "2026-10-21T00:00:00Z",
            cards: [{ id: "review-assigned-card", title: "PAS #526", status: "running" }],
          },
        },
      },
      ...NOTICE_INPUT_REVIEW_EVENTS,
    ] as SoulSSEEvent[];
    store.processEvents(events.map((event, index) => ({ event, eventId: index + 1 })));
    const argonLiveEvents: SoulSSEEvent[] = [
      ...ARGON_REVIEW_EMPTY_STREAM_IDS.flatMap((streamIdentity, index) => [
        {
          type: "text_start",
          timestamp: index * 2,
          streamIdentity,
          liveSeq: 0,
          liveTextMode: "replace",
        } as SoulSSEEvent,
        {
          type: "text_end",
          timestamp: index * 2 + 1,
          streamIdentity,
          liveSeq: 1,
          liveTextMode: "append",
        } as SoulSSEEvent,
      ]),
      {
        type: "text_start",
        timestamp: 20,
        streamIdentity: ARGON_REVIEW_RESPONSE_STREAM_ID,
        liveSeq: 0,
        liveTextMode: "replace",
      },
      {
        type: "text_delta",
        timestamp: 21,
        streamIdentity: ARGON_REVIEW_RESPONSE_STREAM_ID,
        liveSeq: 1,
        liveTextMode: "append",
        text: ARGON_REVIEW_RESPONSE,
      },
      {
        type: "text_end",
        timestamp: 22,
        streamIdentity: ARGON_REVIEW_RESPONSE_STREAM_ID,
        liveSeq: 2,
        liveTextMode: "append",
      },
    ];
    store.processEvents(argonLiveEvents.map(event => ({ event, eventId: 0 })));
    const argonFinalEventId = events.length + 1;
    store.processEvents([
      {
        event: {
          type: "assistant_message",
          content: ARGON_REVIEW_RESPONSE,
          streamIdentity: ARGON_REVIEW_RESPONSE_STREAM_ID,
          _final_for_live_stream: true,
        },
        eventId: argonFinalEventId,
      },
      {
        event: {
          type: "complete",
          result: "Argon 응답 완료",
          attachments: [],
          usage: { input_tokens: 385, output_tokens: 5 },
          total_cost_usd: ARGON_REVIEW_COMPLETE_TOTAL_COST,
        },
        eventId: argonFinalEventId + 1,
      },
    ]);
    setReady(true);
    return () => {
      useDashboardStore.setState(state => {
        const drafts = { ...state.drafts };
        const pendingChatSends = { ...state.pendingChatSends };
        const lastPromptSuggestions = { ...state.lastPromptSuggestions };
        delete drafts[REVIEW_SESSION];
        delete pendingChatSends[REVIEW_SESSION];
        delete lastPromptSuggestions[REVIEW_SESSION];
        if (savedDraft !== undefined) drafts[REVIEW_SESSION] = savedDraft;
        if (savedPending !== undefined) pendingChatSends[REVIEW_SESSION] = savedPending;
        if (savedSuggestion !== undefined) lastPromptSuggestions[REVIEW_SESSION] = savedSuggestion;
        return { ...saved, drafts, pendingChatSends, lastPromptSuggestions };
      });
    };
  }, []);

  const showPending = (status: "sending" | "failed" | null) => {
    const store = useDashboardStore.getState();
    if (!status) {
      store.removePendingChatSend(REVIEW_SESSION, "review-pending");
      return;
    }
    store.setPendingChatSend(REVIEW_SESSION, {
      id: "review-pending", status, text: "대기 발언 첫째 줄\n둘째 줄",
      messageText: "대기 발언 첫째 줄\n둘째 줄", attachmentPaths: [], attachments: [],
      mode: "resume", reason: "전달을 확인하지 못했습니다",
    });
  };
  return <div className={MANUSCRIPT_CHAT_REVIEW_COLUMN_CLASS_NAME}>
    <div className="flex flex-wrap gap-2 pb-3 text-xs text-muted-foreground">
      <button onClick={() => showPending(null)}>원고형</button>
      <button onClick={() => showPending("sending")}>전송 중</button>
      <button onClick={() => showPending("failed")}>전송 실패</button>
      {(["collapsed", "expanded", "hidden"] as const).map((mode) => <button key={mode} aria-pressed={turnUsageMode === mode} onClick={() => {
        setTurnUsageMode(mode);
        useDashboardStore.getState().setPersistentSessionDisplaySettings(REVIEW_SESSION, {
          show_generation_separator: true,
          show_jev_candidates: true,
          show_character: true,
          animate_character: true,
          turn_usage_mode: mode,
          show_work_details: showWorkDetails,
        });
      }}>
        {mode === "collapsed" ? "접어서" : mode === "expanded" ? "펼쳐서" : "숨김"}
      </button>)}
      <button aria-pressed={showWorkDetails} onClick={() => {
        const next = !showWorkDetails;
        setShowWorkDetails(next);
        useDashboardStore.getState().setPersistentSessionDisplaySettings(REVIEW_SESSION, {
          show_generation_separator: true,
          show_jev_candidates: true,
          show_character: true,
          animate_character: true,
          turn_usage_mode: turnUsageMode,
          show_work_details: next,
        });
      }}>작업 세부 표시</button>
    </div>
    <div className="h-screen min-h-0" data-testid="manuscript-review-column">
      {ready && <NoticeInputLinesProvider><ReportTimelineRowProvider render={(line, alignmentInset) => <ReportTimelineRow line={line} alignmentInset={alignmentInset} />}>
        <ChatView presentation="manuscript" historyEnabled={false} showRuntimeStrips={showWorkDetails} fileUploadUrl="/api/attachments/sessions" />
      </ReportTimelineRowProvider></NoticeInputLinesProvider>}
    </div>
  </div>;
}

export function PersistentManuscriptChatReviewSample() {
  const { chatTypographyStyle } = useChatTypography();
  const tree = useDashboardStore(state => state.tree);
  const { t, i18n } = useTranslation();
  const language = resolveLanguage(i18n.resolvedLanguage, []);
  const rawReviewMessages = useMemo(
    () => flattenTree(tree, { text: { t, language } }).filter(message =>
      message.deliveryId === PAS_REVIEW_COMPLETION_DELIVERY_ID
      || message.deliveryId === PAS_REVIEW_FOLLOWUP_DELIVERY_ID
      || message.inputId === PAS_REVIEW_AGENT_INPUT_ID
      || message.inputId === PAS_REVIEW_HUMAN_INPUT_ID
      || message.content === PAS_REVIEW_ASSISTANT_RESPONSE
      || ARGON_REVIEW_EMPTY_TEXT_NODE_IDS.includes(message.treeNodeId ?? "")
      || message.treeNodeId === "text-" + ARGON_REVIEW_RESPONSE_STREAM_ID
      || (message.treeNodeType === "complete" && message.totalCostUsd === ARGON_REVIEW_COMPLETE_TOTAL_COST)),
    [language, t, tree],
  );
  return <ChatAttachmentLoaderProvider loader={reviewAttachmentLoader}>
    <div className="flex w-full flex-col items-center gap-4 overflow-x-hidden lg:flex-row lg:items-start lg:justify-center" data-testid="persistent-manuscript-chat-review">
      <div className={DEFAULT_CHAT_REVIEW_COLUMN_CLASS_NAME} style={chatTypographyStyle} data-testid="default-review-column" data-chat-presentation="default">
        <p className="px-3 py-2 text-sm font-medium text-muted-foreground">기본 모양</p>
        {messages.map(msg => <ChatMessageItem key={msg.id} msg={msg} sessionId="components-review-pas" />)}
        {rawReviewMessages.map(msg => <ChatMessageItem key={msg.id} msg={msg} sessionId={REVIEW_SESSION} />)}
        <div className="mt-4 border-t border-border/70 pt-2" data-testid="manuscript-schedules-caption-sample">
          <p className="px-3 py-1 text-sm font-medium text-muted-foreground">예약 머리줄</p>
          <ClaudeRuntimeSchedulesPanel sessionId={REVIEW_SESSION} runtime={REVIEW_RUNTIME} tone="calm" variant="caption" />
        </div>
      </div>
      <ManuscriptColumn />
    </div>
  </ChatAttachmentLoaderProvider>;
}
