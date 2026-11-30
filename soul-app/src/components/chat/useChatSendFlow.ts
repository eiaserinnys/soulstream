import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import type { ApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type { Session } from '../../api/types';
import type { ReportReplyDraft, ReportSendContext } from '../../lib/persistent-report';
import { appendAttachmentPathNotes } from '../../../../packages/wire-schema/src/attachment_path_notes';
import {
  useChatStore,
  createOptimisticUserEvent,
  pickOptimisticVariant,
  type PendingOptimisticAttachment,
  type PendingOptimisticEvent,
} from '../../store/chatStore';
// ChatAttachment 타입은 import하지 않는다. 전송 경로와 복원을 위한 path/name만 구조적으로
// 받아 첨부 도메인의 lifecycle은 알지 않는다.

/** 서버가 판의 카드 질문 답으로 접수했음을 알리는 이유. PAS 채팅 echo 없이 같은 요청 ID의 pending 슬롯을 정리한다. */
export const CARD_QUESTION_ANSWERED_REASON = 'card_question_answered';

export interface UseChatSendFlowDeps {
  getMessageContext?: (text: string) => ReportSendContext;
  /** API 클라이언트. null이면 재시도 가능한 준비 중 오류를 노출한다. */
  api: ApiClient | null;
  /** 현재 세션 ID. undefined면 세션 식별 오류를 노출한다. */
  sessionId: string | undefined;
  /** 현재 세션 객체. status에 따라 optimistic variant 결정 (서버 분기 거울, chatStore.pickOptimisticVariant 참조). */
  session: Pick<Session, 'status' | 'nodeId'> | undefined;
  /** 전송·복원에 필요한 첨부 path와 선택 이름. 첨부 lifecycle에는 의존하지 않는다. */
  attachments: ReadonlyArray<{ path: string; name?: string }>;
  /** 모든 첨부가 업로드되어 전송할 수 있는 상태인지 나타낸다. */
  attachmentsReady: boolean;
  /** 실제 전송을 시작한 직후 첨부 목록을 비운다. */
  clearAttachments: () => void;
  /**
   * 송신 시점에 list viewport를 visual bottom으로 정렬한다.
   * 호출자(ChatBody)가 flatListRef를 캡슐화하여 RAF로 호출하는 콜백을 주입한다.
   *
   * 정본 분리 (design-principles §3):
   * - (1) loadHistoryPage if(!before) — 첫 페이지 진입 시 1회 (resume UX)
   * - (2) MVCP autoscrollToTopThreshold:10 — 라이브 데이터 매 건 (offset 임계 안일 때)
   * - (3) 본 콜백 — 사용자 송신 시 1회 (baseline 정렬 → (2)가 반드시 잡도록 보장)
   * 세 정본은 서로 다른 이벤트의 정본이며, 본 콜백이 (2)의 race 영역을 닫는다.
   *
   * MVCP autoscrollToTopThreshold:10은 contentOffset이 임계 안일 때만 자동 추적하므로,
   * 키보드/KAV transform/attachmentRow measurement race 영역에서는 침묵한다.
   * 사용자 액션 시점에 명시 정렬하여 그 race 영역을 닫는다 — 회귀의 구조적 차단.
   */
  scrollToBottom: () => void;
  /** offline current-open session의 입력 race를 UI 아래 경계에서도 차단한다. */
  disabled?: boolean;
  /** UI 사용 로그용 최소 송신 사실. 원문·첨부 경로는 전달하지 않는다. */
  onUsageEvent?: (event: ChatSendUsageEvent) => void;
}

export type ChatSendUsageEvent =
  | { kind: 'submit'; draftLength: number; flowId?: string | null }
  | {
    kind: 'result';
    status: 'ok' | 'error' | 'aborted';
    durationMs: number;
    flowId?: string | null;
    errorCode?: string;
    sessionEventId?: string | number;
  };

export interface UseChatSendFlowResult {
  sending: boolean;
  hasPendingOptimistic: boolean;
  sendError: string | null;
  sendErrorCode: ChatSendErrorCode | null;
  retryPendingOptimistic: (eventId: string) => Promise<void>;
  restorePendingOptimistic: (
    eventId: string,
    currentText: string,
  ) => { inputText: string; attachments: PendingOptimisticAttachment[]; reportReply?: ReportReplyDraft } | undefined;
  /**
   * 사용자가 입력한 텍스트를 송신한다.
   *
   * @param text 호출자가 전달한 본문. 비어 있어도 전송 준비된 첨부가 있으면 보낸다.
   * @param onCleared 실제 송신을 시작하며 입력창을 비울 때 호출.
   * @param flowId 입력창 비우기 전 현재 compose flow ID.
   */
  handleSend: (text: string, onCleared: () => void, flowId?: string | null) => Promise<void>;
  /**
   * 전달 장부에서 실패로 닫힌 말풍선의 글을 같은 세션으로 다시 보낸다.
   * 입력창·대기 첨부는 건드리지 않고, 기존 전송과 같은 pending 칸으로 보내는 중을 표시한다.
   */
  retryFailedDelivery: (
    message: { text: string; attachmentPaths: readonly string[] },
  ) => Promise<void>;
}

export type ChatSendErrorCode = 'apiUnavailable' | 'sessionUnavailable' | 'disabled';
const CHAT_SEND_ERROR_KEYS: Record<ChatSendErrorCode, string> = {
  apiUnavailable: 'app-chat:send.apiUnavailable',
  sessionUnavailable: 'app-chat:send.sessionUnavailable',
  disabled: 'app-chat:send.nodeWaiting',
};

/**
 * 채팅 송신 흐름의 비-React 부분을 캡슐화한 훅.
 *
 * § 추출 근거:
 * - design-principles §10(인터페이스가 테스트 표면) — ChatBody 풀 mount 비용 회피
 * - module-size-limit (ChatBody.tsx 497줄 → 본 추출로 안전 마진 확보)
 * - 사용자 송신 시점의 정본 snap을 외부 주입 가능한 형태로 표면화하여 회귀 방지 테스트 가능
 *
 * § 회귀 차단 invariant:
 * 사용자가 메시지를 송신하는 모든 경로(빈 입력 제외)에서 scrollToBottom이 정확히 1회 호출되어야 한다.
 * api.intervene 실패 분기에서도 호출됨 — 송신 직후 placeholder가 시각적으로 보였으므로 정렬은 의미 있다.
 */
export function useChatSendFlow(
  deps: UseChatSendFlowDeps,
): UseChatSendFlowResult {
  const {
    api,
    sessionId,
    session,
    attachments,
    attachmentsReady,
    clearAttachments,
    scrollToBottom,
    disabled = false,
    onUsageEvent,
    getMessageContext,
  } = deps;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  useTranslation();
  const [sendErrorCode, setSendErrorCode] = useState<ChatSendErrorCode | null>(null);
  const pendingOptimistic = useChatStore((state) =>
    sessionId ? state.pendingOptimisticBySession[sessionId] : undefined,
  );
  const sending = pendingOptimistic?.pendingStatus === 'sending';
  const hasPendingOptimistic = pendingOptimistic?.pendingStatus !== undefined;

  useEffect(() => {
    setSendErrorCode(null);
  }, [sessionId]);

  async function handleSend(
    text: string,
    onCleared: () => void,
    usageFlowId?: string | null,
  ): Promise<void> {
    const msg = text.trim();
    if (!attachmentsReady || (!msg && attachments.length === 0)) return;
    if (!api) {
      setSendErrorCode('apiUnavailable');
      return;
    }
    if (!sessionId) {
      setSendErrorCode('sessionUnavailable');
      return;
    }
    if (useChatStore.getState().pendingOptimisticBySession[sessionId]?.pendingStatus) {
      return;
    }
    if (disabledRef.current) {
      setSendErrorCode('disabled');
      return;
    }
    setSendErrorCode(null);
    // optimistic insert: 사용자가 보낸 메시지를 즉시 채팅 뷰에 표시. events 배열이 아닌
    // 별도 슬롯(pendingOptimisticBySession)에 보관하여 RN ScrollView Caveat 1 (reordering jank)
    // 회피. 서버 user_message/intervention_sent SSE가 도착하면 mergeEvents가 텍스트 일치로
    // 슬롯을 비운다 (시나리오 A, type-agnostic). 전송 실패는 같은 칸의 상태만 바꾼다.
    //
    // variant 결정: 서버 task_manager.add_intervention의 분기를 거울처럼 따른다.
    // - RUNNING 세션: intervention_queue 경로 → 서버가 'intervention_sent'(주황) emit
    // - 그 외(완료/오류/idle 등): create_task 경로 → 서버가 'user_message'(파랑) emit
    // 색을 정합시켜 옵티미스틱 → 진짜 이벤트 전환 시 색 깜빡임을 제거한다.
    // race(클릭 직후 status 전환)는 chatStore의 type-agnostic dedup이 받친다.
    const attachmentItems = attachments.map(({ path, name }) => ({ path, name }));
    const paths = attachmentItems.map((attachment) => attachment.path);
    const messageText = appendAttachmentPathNotes(
      msg,
      paths.length > 0 ? paths : undefined
    );
    const variant = pickOptimisticVariant(session?.status);
    const optimisticEvent = createOptimisticUserEvent(messageText, variant);
    const optimistic: PendingOptimisticEvent = {
      ...optimisticEvent,
      data: {
        ...optimisticEvent.data,
        ...(paths.length > 0 ? { attachments: paths } : {}),
        ...(session?.nodeId ? { node_id: session.nodeId } : {}),
      },
      pendingStatus: 'sending',
      originalText: text,
      attachmentItems,
      usageFlowId,
      ...getMessageContext?.(text),
    };
    useChatStore.getState().setPendingOptimistic(sessionId, optimistic, true);
    // 사용자 액션 시점의 정본 snap 트리거 — typing indicator(=session.status='running'이
    // 켜질 때 reversedItems[0]로 들어가는 항목)가 InputBar에 가려지는 회귀를 구조적으로 차단.
    // (자세한 의미는 deps.scrollToBottom 주석 참조)
    scrollToBottom();
    reportUsage(onUsageEvent, {
      kind: 'submit',
      draftLength: text.length,
      ...(usageFlowId === undefined ? {} : { flowId: usageFlowId }),
    });
    onCleared();
    clearAttachments();
    await sendPendingOptimistic(optimistic);
  }

  async function retryFailedDelivery(
    message: { text: string; attachmentPaths: readonly string[] },
  ): Promise<void> {
    const msg = message.text.trim();
    const paths = message.attachmentPaths.filter(
      (path, index, all) => path.length > 0 && all.indexOf(path) === index,
    );
    if (!attachmentsReady || (!msg && paths.length === 0)) return;
    if (!api) {
      setSendErrorCode('apiUnavailable');
      return;
    }
    if (!sessionId) {
      setSendErrorCode('sessionUnavailable');
      return;
    }
    if (useChatStore.getState().pendingOptimisticBySession[sessionId]?.pendingStatus) {
      return;
    }
    if (disabledRef.current) {
      setSendErrorCode('disabled');
      return;
    }
    setSendErrorCode(null);
    const messageText = appendAttachmentPathNotes(
      msg,
      paths.length > 0 ? paths : undefined,
    );
    const attachmentItems = paths.map((path) => ({ path }));
    const variant = pickOptimisticVariant(session?.status);
    const optimisticEvent = createOptimisticUserEvent(messageText, variant);
    const optimistic: PendingOptimisticEvent = {
      ...optimisticEvent,
      data: {
        ...optimisticEvent.data,
        ...(paths.length > 0 ? { attachments: paths } : {}),
        ...(session?.nodeId ? { node_id: session.nodeId } : {}),
      },
      pendingStatus: 'sending',
      originalText: message.text,
      attachmentItems,
      ...getMessageContext?.(message.text),
    };
    useChatStore.getState().setPendingOptimistic(sessionId, optimistic, true);
    scrollToBottom();
    reportUsage(onUsageEvent, {
      kind: 'submit',
      draftLength: message.text.length,
    });
    await sendPendingOptimistic(optimistic);
  }

  async function retryPendingOptimistic(eventId: string): Promise<void> {
    if (!api || !sessionId) return;
    const pending = useChatStore.getState().pendingOptimisticBySession[sessionId];
    if (!pending || pending.id !== eventId || pending.pendingStatus !== 'failed') {
      return;
    }
    useChatStore.getState().updatePendingOptimisticStatus(sessionId, eventId, 'sending');
    const text = pending.originalText ?? String(pending.data.text ?? '');
    reportUsage(onUsageEvent, {
      kind: 'submit',
      draftLength: text.length,
      ...(pending.usageFlowId === undefined ? {} : { flowId: pending.usageFlowId }),
    });
    await sendPendingOptimistic(pending);
  }

  function restorePendingOptimistic(
    eventId: string,
    currentText: string,
  ): { inputText: string; attachments: PendingOptimisticAttachment[]; reportReply?: ReportReplyDraft } | undefined {
    if (!sessionId) return undefined;
    const pending = useChatStore.getState().pendingOptimisticBySession[sessionId];
    if (!pending || pending.id !== eventId || pending.pendingStatus !== 'failed') {
      return undefined;
    }
    useChatStore.getState().clearPendingOptimistic(sessionId, eventId);
    const originalText = pending.originalText ?? '';
    return {
      inputText: currentText.length > 0 && currentText !== originalText
        ? `${originalText}\n\n${currentText}`
        : originalText,
      attachments: pending.attachmentItems ?? [],
      ...(pending.reportReply ? { reportReply: pending.reportReply } : {}),
    };
  }

  async function sendPendingOptimistic(pending: PendingOptimisticEvent): Promise<void> {
    if (!api || !sessionId) return;
    const sentAt = Date.now();
    const messageText = String(pending.data.text ?? '');
    const paths = pending.attachmentItems?.map((attachment) => attachment.path) ?? [];
    try {
      const verdict = await (pending.contextItems?.length
        ? api.intervene(sessionId, messageText, paths.length > 0 ? paths : undefined, pending.contextItems)
        : api.intervene(sessionId, messageText, paths.length > 0 ? paths : undefined));
      if (verdict.delivered === null || verdict.outcome === 'unknown') {
        useChatStore.getState().updatePendingOptimisticStatus(
          sessionId,
          pending.id,
          'failed',
          translate('app-chat:message.deliveryUnconfirmed'),
        );
        reportUsage(onUsageEvent, {
          kind: 'result',
          status: 'aborted',
          durationMs: Date.now() - sentAt,
          ...(pending.usageFlowId === undefined ? {} : { flowId: pending.usageFlowId }),
        });
        return;
      }
      if (verdict.reason === CARD_QUESTION_ANSWERED_REASON) {
        useChatStore.getState().clearPendingOptimistic(sessionId, pending.id);
      }
      reportUsage(onUsageEvent, {
        kind: 'result',
        status: 'ok',
        durationMs: Date.now() - sentAt,
        ...(pending.usageFlowId === undefined ? {} : { flowId: pending.usageFlowId }),
        ...(verdict.sessionEventId === undefined
          ? {}
          : { sessionEventId: verdict.sessionEventId }),
      });
    } catch (e: any) {
      useChatStore.getState().updatePendingOptimisticStatus(
        sessionId,
        pending.id,
        'failed',
        getSendFailureReason(e),
      );
      reportUsage(onUsageEvent, {
        kind: 'result',
        status: 'error',
        durationMs: Date.now() - sentAt,
        ...(pending.usageFlowId === undefined ? {} : { flowId: pending.usageFlowId }),
        errorCode: usageErrorCode(e),
      });
    }
  }

  return {
    sending,
    hasPendingOptimistic,
    sendError: sendErrorCode && translate(CHAT_SEND_ERROR_KEYS[sendErrorCode]),
    sendErrorCode,
    handleSend,
    retryPendingOptimistic,
    restorePendingOptimistic,
    retryFailedDelivery,
  };
}

export function getSendFailureReason(error: unknown): string {
  if (error instanceof ApiHttpError) {
    let message = `HTTP ${error.status}`;
    try {
      const body = JSON.parse(error.body) as {
        detail?: string | { error?: { message?: string } };
        error?: { message?: string };
      };
      if (typeof body.detail === 'string') message = body.detail;
      else if (body.detail?.error?.message) message = body.detail.error.message;
      else if (body.error?.message) message = body.error.message;
    } catch {
      // Non-JSON bodies use the stable HTTP status fallback.
    }
    return translate('ui:chat.sendFailed', { detail: message });
  }
  return translate('app-chat:message.deliveryUnconfirmed');
}

function reportUsage(
  callback: UseChatSendFlowDeps['onUsageEvent'],
  event: ChatSendUsageEvent,
): void {
  try {
    callback?.(event);
  } catch (error) {
    // 수집은 부가 기능이다. 송신 결과를 뒤집거나 사용자에게 오류를 보이지 않는다.
    console.warn('[chat] usage event skipped:', error);
  }
}

function usageErrorCode(error: unknown): string {
  if (error instanceof Error && error.name && error.name !== 'Error') {
    return error.name.slice(0, 80);
  }
  return 'request_failed';
}
