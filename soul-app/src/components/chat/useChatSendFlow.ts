import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Crypto from 'expo-crypto';
import { translate } from '../../i18n/appI18n';
import type { ApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type { Session } from '../../api/types';
import { appendAttachmentPathNotes } from '../../../../packages/wire-schema/src/attachment_path_notes';
import {
  useChatStore,
  anchorPendingEvent,
  createOptimisticUserEvent,
  pickOptimisticVariant,
  OPTIMISTIC_USER_ID_PREFIX,
  type PendingOptimisticAttachment,
  type PendingOptimisticEvent,
} from '../../store/chatStore';
import {
  awaitChatDelivery,
  chatFailureResult,
  chatOutbox,
  chatVerdictResult,
  enqueueChatMessage,
  getChatDraft,
  retryChatMessage,
  type ChatSender,
} from '../../lib/optimistic/chat-outbox';

export const CARD_QUESTION_ANSWERED_REASON = 'card_question_answered';

export interface UseChatSendFlowDeps {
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
  ) => { inputText: string; attachments: PendingOptimisticAttachment[] } | undefined;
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
   * 입력창·대기 첨부는 건드리지 않고, 기존 전송과 같은 대기열로 보내는 중을 표시한다.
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
  } = deps;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  useTranslation();
  const [sendErrorCode, setSendErrorCode] = useState<ChatSendErrorCode | null>(null);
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
    if (disabledRef.current) {
      setSendErrorCode('disabled');
      return;
    }
    setSendErrorCode(null);
    const attachmentItems = attachments.map(({ path, name }) => ({ path, name }));
    const paths = attachmentItems.map((attachment) => attachment.path);
    const messageText = appendAttachmentPathNotes(
      msg,
      paths.length > 0 ? paths : undefined
    );
    const deliveryId = enqueue(sessionId, messageText, text, attachmentItems, usageFlowId);
    scrollToBottom();
    reportUsage(onUsageEvent, {
      kind: 'submit',
      draftLength: text.length,
      ...(usageFlowId === undefined ? {} : { flowId: usageFlowId }),
    });
    onCleared();
    clearAttachments();
    await awaitChatDelivery(sessionId, deliveryId);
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
    const deliveryId = enqueue(sessionId, messageText, message.text, attachmentItems);
    scrollToBottom();
    reportUsage(onUsageEvent, {
      kind: 'submit',
      draftLength: message.text.length,
    });
    await awaitChatDelivery(sessionId, deliveryId);
  }

  function enqueue(
    targetSessionId: string,
    messageText: string,
    originalText: string,
    attachmentItems: PendingOptimisticAttachment[],
    usageFlowId?: string | null,
  ): string {
    const deliveryId = Crypto.randomUUID();
    const paths = attachmentItems.map((attachment) => attachment.path);
    const optimistic = createOptimisticUserEvent(messageText, pickOptimisticVariant(session?.status));
    const event: PendingOptimisticEvent = anchorPendingEvent({
      ...optimistic,
      id: `${OPTIMISTIC_USER_ID_PREFIX}${deliveryId}`,
      data: {
        ...optimistic.data,
        ...(paths.length > 0 ? { attachments: paths } : {}),
        ...(session?.nodeId ? { node_id: session.nodeId } : {}),
      },
      originalText,
      attachmentItems,
      usageFlowId,
    }, useChatStore.getState().eventsBySession[targetSessionId] ?? []);
    enqueueChatMessage(targetSessionId, deliveryId, { event, send: sender(event) });
    return deliveryId;
  }

  function failedItem(eventId: string) {
    if (!sessionId) return undefined;
    const item = chatOutbox.getItems(sessionId)
      .find((candidate) => `${OPTIMISTIC_USER_ID_PREFIX}${candidate.deliveryId}` === eventId);
    const pending = useChatStore.getState().outboxBySession[sessionId]
      ?.find((candidate) => candidate.id === eventId);
    return item?.status === 'failed' && pending ? { item, pending, sessionId } : undefined;
  }

  async function retryPendingOptimistic(eventId: string): Promise<void> {
    const failed = failedItem(eventId);
    if (!api || !failed) return;
    const { item, pending } = failed;
    const text = pending.originalText ?? item.text;
    reportUsage(onUsageEvent, {
      kind: 'submit',
      draftLength: text.length,
      ...(pending.usageFlowId === undefined ? {} : { flowId: pending.usageFlowId }),
    });
    retryChatMessage(failed.sessionId, item.deliveryId, sender(pending));
    await awaitChatDelivery(failed.sessionId, item.deliveryId);
  }

  function restorePendingOptimistic(
    eventId: string,
    currentText: string,
  ): { inputText: string; attachments: PendingOptimisticAttachment[] } | undefined {
    const failed = failedItem(eventId);
    if (!failed) return undefined;
    chatOutbox.remove(failed.sessionId, failed.item.deliveryId);
    const originalText = failed.pending.originalText ?? '';
    return {
      inputText: currentText.length > 0 && currentText !== originalText
        ? `${originalText}\n\n${currentText}`
        : originalText,
      attachments: failed.pending.attachmentItems ?? [],
    };
  }

  function sender(pending: PendingOptimisticEvent): ChatSender {
    const client = api!;
    return async (item) => {
      const sentAt = Date.now();
      const flow = pending.usageFlowId === undefined ? {} : { flowId: pending.usageFlowId };
      const paths = item.attachments?.length ? [...item.attachments] : undefined;
      try {
        const verdict = await client.intervene(item.sessionId, item.text, paths, undefined, item.deliveryId);
        const result = chatVerdictResult(verdict);
        if (result.kind !== 'success') {
          reportUsage(onUsageEvent, { kind: 'result', status: 'aborted', durationMs: Date.now() - sentAt, ...flow });
          return result;
        }
        if (verdict.reason === CARD_QUESTION_ANSWERED_REASON) {
          chatOutbox.remove(item.sessionId, item.deliveryId);
        }
        reportUsage(onUsageEvent, {
          kind: 'result',
          status: 'ok',
          durationMs: Date.now() - sentAt,
          ...flow,
          ...(verdict.sessionEventId === undefined
            ? {}
            : { sessionEventId: verdict.sessionEventId }),
        });
        return result;
      } catch (error) {
        const draft = getChatDraft(item.deliveryId);
        if (draft) draft.failureText = getSendFailureReason(error);
        reportUsage(onUsageEvent, {
          kind: 'result',
          status: 'error',
          durationMs: Date.now() - sentAt,
          ...flow,
          errorCode: usageErrorCode(error),
        });
        return chatFailureResult(error);
      }
    };
  }

  return {
    sending: false,
    hasPendingOptimistic: false,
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
