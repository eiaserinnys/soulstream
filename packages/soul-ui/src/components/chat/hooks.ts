/**
 * ChatView 전용 hooks
 *
 * useLlmContext: LLM 세션 여부와 모델/프로바이더 정보를 반환.
 * useLazyLoadContent: truncate된 콘텐츠의 전체 로드 상태 관리.
 */

import { useTranslation } from "react-i18next";
import { useMemo, useState, useRef, useCallback, useEffect } from "react";
import { useChatStore } from "../../stores/chat-store-scope";
import type { ChatMessage } from "../../lib/flatten-tree";
import { toolResultToText } from "../../shared/tool-result";
import {
  ARCHIVE_THAW_TIMEOUT_MS,
  archiveRetryDelayMs,
  waitForArchiveRetry,
} from "./useMessageHistoryBuffer";

// === LLM Context ===

export interface LlmContext {
  isLlm: boolean;
  llmModel?: string;
  llmProvider?: string;
}

export function useLlmContext(): LlmContext {
  const activeSessionSummary = useChatStore((s) => s.activeSessionSummary);
  const sessionType = activeSessionSummary?.sessionType;
  const llmModel = activeSessionSummary?.llmModel;
  const llmProvider = activeSessionSummary?.llmProvider;
  return useMemo(() => {
    if (sessionType !== "llm") return { isLlm: false };
    return {
      isLlm: true,
      llmModel,
      llmProvider,
    };
  }, [sessionType, llmModel, llmProvider]);
}

// === Truncation Lazy Load ===

export function useLazyLoadContent(
  msg: ChatMessage,
): {
  displayContent: string | undefined;
  isTruncated: boolean;
  loading: boolean;
  error: string | null;
  loadFullContent: () => void;
} {
  const { t } = useTranslation();
  const activeSessionKey = useChatStore((s) => s.activeSessionKey);
  const [fullContent, setFullContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadingRef = useRef(false);

  const isTruncated = !!msg.isTruncated && fullContent === null;

  const loadFullContent = useCallback(async () => {
    if (!activeSessionKey || !msg.fullContentEventId || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(activeSessionKey)}/events/${msg.fullContentEventId}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const record = await res.json();
      const event = record.event;
      // tool_result 이벤트: result 필드, thinking 이벤트: thinking 필드
      const content = event.type === "tool_result"
        ? toolResultToText(event.result)
        : event.thinking ?? event.text ?? "";
      setFullContent(content);
    } catch {
      setError(t("ui.chat.contentLoadFailed"));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [activeSessionKey, msg.fullContentEventId, t]);

  // tool 메시지의 경우 toolResult, thinking의 경우 content
  const baseContent =
    msg.treeNodeType === "thinking"
      ? msg.thinkingContent ?? msg.content
      : msg.toolResult;

  return {
    displayContent: fullContent ?? baseContent,
    isTruncated,
    loading,
    error,
    loadFullContent,
  };
}

export interface ToolTraceResponse {
  timeline_id: string;
  tool_use_id: string;
  tool_name?: string;
  status?: "running" | "completed" | "error";
  is_error?: boolean;
  input?: unknown;
  result?: unknown;
  progress?: Array<{ id: number; event_type: string; payload: Record<string, unknown>; created_at: string }>;
}

export function buildToolTraceUrl(sessionId: string, timelineId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/timeline/${encodeURIComponent(timelineId)}/trace`;
}

function stringifyTraceValue(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const record = item as Record<string, unknown>;
          const text = record.text ?? record.content;
          return typeof text === "string" ? text : "";
        }
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function progressText(trace: ToolTraceResponse | null): string {
  if (!trace?.progress?.length) return "";
  return trace.progress
    .map((event) => {
      const payload = event.payload ?? {};
      const text = payload.text ?? payload.message;
      return typeof text === "string" ? text : "";
    })
    .filter(Boolean)
    .join("\n");
}

export function useLazyLoadToolTrace(
  msg: ChatMessage,
): {
  inputContent: string | undefined;
  resultContent: string | undefined;
  progressContent: string | undefined;
  loading: boolean;
  error: string | null;
  loadTrace: () => void;
} {
  const { t } = useTranslation();
  const activeSessionKey = useChatStore((s) => s.activeSessionKey);
  const [trace, setTrace] = useState<ToolTraceResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadingRef = useRef(false);
  const activeSessionKeyRef = useRef(activeSessionKey);
  activeSessionKeyRef.current = activeSessionKey;
  const archiveAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    archiveAbortRef.current?.abort();
    archiveAbortRef.current = null;
  }, [activeSessionKey]);

  const loadTrace = useCallback(async () => {
    if (!activeSessionKey || !msg.toolTraceId || trace || loadingRef.current) return;
    const sessionKey = activeSessionKey;
    const controller = new AbortController();
    archiveAbortRef.current?.abort();
    archiveAbortRef.current = controller;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    let thawStartedAt: number | null = null;
    try {
      for (;;) {
        const res = await fetch(buildToolTraceUrl(sessionKey, msg.toolTraceId), {
          credentials: "include",
          signal: controller.signal,
        });
        if (res.status === 202) {
          const body = await res.json().catch(() => null) as {
            code?: unknown;
            retryAfterMs?: unknown;
          } | null;
          if (body?.code === "SESSION_ARCHIVE_THAWING") {
            thawStartedAt ??= Date.now();
            if (Date.now() - thawStartedAt >= ARCHIVE_THAW_TIMEOUT_MS) {
              throw new Error("archive thaw timed out");
            }
            await waitForArchiveRetry(
              archiveRetryDelayMs(body.retryAfterMs),
              controller.signal,
            );
            if (controller.signal.aborted || activeSessionKeyRef.current !== sessionKey) return;
            continue;
          }
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (activeSessionKeyRef.current !== sessionKey) return;
        setTrace((await res.json()) as ToolTraceResponse);
        return;
      }
    } catch {
      if (controller.signal.aborted || activeSessionKeyRef.current !== sessionKey) return;
      setError(t("ui.chat.traceLoadFailed"));
    } finally {
      if (archiveAbortRef.current === controller) archiveAbortRef.current = null;
      loadingRef.current = false;
      if (activeSessionKeyRef.current === sessionKey) setLoading(false);
    }
  }, [activeSessionKey, msg.toolTraceId, trace, t]);

  return {
    inputContent: stringifyTraceValue(trace?.input ?? msg.toolInput),
    resultContent:
      trace && Object.prototype.hasOwnProperty.call(trace, "result")
        ? toolResultToText(trace.result)
        : msg.toolResult,
    progressContent: progressText(trace),
    loading,
    error,
    loadTrace,
  };
}

// === Single event record (search original) ===

export interface SessionEventRecordEvent {
  type?: string;
  text?: string;
  thinking?: string;
  result?: unknown;
  tool_use_id?: string;
  [key: string]: unknown;
}

export interface SessionEventRecord {
  id: number;
  event: SessionEventRecordEvent;
}

/** 검색 결과 이벤트 원문을 단건으로 읽는다. 404와 실패는 호출자가 문구로 바꾼다. */
export async function fetchSessionEventRecord(
  sessionId: string,
  eventId: number,
): Promise<SessionEventRecord> {
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/events/${eventId}`,
    { credentials: "include" },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as SessionEventRecord;
}

/** 원문 카드 본문: tool_result는 result, thinking은 thinking, 그 밖에는 text. */
export function sessionEventRecordBody(event: SessionEventRecordEvent): string {
  if (event.type === "tool_result") return toolResultToText(event.result);
  return event.thinking ?? event.text ?? "";
}
