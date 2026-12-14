/** timeline page 요청과 보관 저장소 되살림(202)·보관 불가(200) 응답 해석. */

/** 초기 로드 / prepend 페이지 크기 (soul-app ChatBody.tsx:43과 동기화 — atom 88d8c640) */
export const HISTORY_PAGE_SIZE = 100;
/** 처음 202를 받은 때부터 이만큼 지나도 202면 기존 이력 실패로 바꾼다. */
export const ARCHIVE_THAW_TIMEOUT_MS = 120_000;
const ARCHIVE_RETRY_MIN_MS = 1_000;
const ARCHIVE_RETRY_MAX_MS = 10_000;

/**
 * Chat transcript가 생성하거나 상태를 해소하는 timeline 타입만 요청한다.
 * thinking은 라이브 표시에는 쓰이지만 과거 transcript 복원에서는 제외한다.
 * 원문 payload가 큰 고빈도 thinking/context/realtime 행이 페이지·응답 byte 예산을
 * 잠식하지 않게 하는 것이 이 서버-side projection의 목적이다.
 */
export const CHAT_HISTORY_EVENT_TYPES = [
  "user_message",
  "intervention_sent",
  "session_notification",
  "assistant_message",
  "turn_summary",
  "debug",
  "generation_started",
  "report_timeline",
  "report_timeline_question_closed",
  "tool_start",
  "tool_result",
  "error",
  "assistant_error",
  "system_message",
  "compact",
  "input_request",
  "input_request_expired",
  "input_request_responded",
  "tool_approval_requested",
  "tool_approval_resolved",
  "away_summary",
] as const;

/** 서버 응답의 단일 메시지 (soul_common.db.session_db.read_timeline) */
export interface HistoricalMessage {
  id: number;
  parent_event_id: number | null;
  event_type: string;
  payload: Record<string, unknown>;
  /** ISO8601 timestamp */
  created_at: string;
}

export interface TimelineResponse {
  messages: HistoricalMessage[];
  /** 다음 페이지 커서 (ISO timestamp). null이면 더 이상 과거 메시지 없음 */
  next_cursor: string | null;
  /** 더 새로운 쪽 커서. 이어 읽기(after)로만 생기며, null이면 최신 끝. */
  newer_cursor?: string | null;
  archive?: { state?: string };
}

/**
 * timeline 한 쪽 요청의 의도.
 * - older: 앞선 페이지(prepend)
 * - newer: 표적 창 아래쪽 잇기
 * - around: 표적 주변 창을 한 번에 받기
 */
export type HistoryPageQuery =
  | { direction: "older"; before: string | null }
  | { direction: "newer"; after: string }
  | { direction: "around"; eventId: number };

export type HistoryPageResult =
  | { kind: "page"; page: TimelineResponse; archiveUnavailable: boolean }
  | { kind: "thawing"; retryAfterMs: number };

export function archiveRetryDelayMs(value: unknown): number {
  const ms = typeof value === "number" && Number.isFinite(value)
    ? value
    : ARCHIVE_RETRY_MIN_MS;
  return Math.min(ARCHIVE_RETRY_MAX_MS, Math.max(ARCHIVE_RETRY_MIN_MS, ms));
}

export function waitForArchiveRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function buildTimelinePageUrl(
  sessionId: string,
  query: HistoryPageQuery,
  includeTurnUsage = false,
): string {
  const eventTypes = includeTurnUsage
    ? [...CHAT_HISTORY_EVENT_TYPES, "context_usage", "complete"]
    : CHAT_HISTORY_EVENT_TYPES;
  const qs = new URLSearchParams({
    limit: String(HISTORY_PAGE_SIZE),
    event_types: eventTypes.join(","),
  });
  if (query.direction === "older") {
    if (query.before !== null) qs.set("before", query.before);
  } else if (query.direction === "newer") {
    qs.set("after", query.after);
  } else {
    qs.set("around", String(query.eventId));
  }
  return `/api/sessions/${encodeURIComponent(sessionId)}/timeline?${qs}`;
}

export function buildHistoryPageUrl(
  sessionId: string,
  before: string | null,
  includeTurnUsage = false,
): string {
  return buildTimelinePageUrl(sessionId, { direction: "older", before }, includeTurnUsage);
}

export async function fetchHistoryPage(
  sessionId: string,
  query: HistoryPageQuery,
  signal: AbortSignal,
  includeTurnUsage: boolean,
): Promise<HistoryPageResult> {
  const response = await fetch(buildTimelinePageUrl(sessionId, query, includeTurnUsage), {
    credentials: "include",
    signal,
  });
  if (response.status === 202) {
    const body = await response.json().catch(() => null) as {
      code?: unknown;
      retryAfterMs?: unknown;
    } | null;
    if (body?.code === "SESSION_ARCHIVE_THAWING") {
      return { kind: "thawing", retryAfterMs: archiveRetryDelayMs(body.retryAfterMs) };
    }
    throw new Error(`timeline request failed: ${response.status}`);
  }
  if (!response.ok) {
    throw new Error(`timeline request failed: ${response.status}`);
  }
  const page = (await response.json()) as TimelineResponse;
  return {
    kind: "page",
    page,
    archiveUnavailable: page.archive?.state === "unavailable",
  };
}
