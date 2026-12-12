import { useTranslation } from "react-i18next";
import { useCallback, useState } from "react";
import { resolveLanguage } from "@soulstream/i18n";
import { cardErrorTranslationKey } from "../../cards/card-api";
import type { PendingChatSend, PendingChatSendAttachment } from "../../stores/dashboard-store-types";
import { deliverChatMessage } from "../../stores/chat-outbox";
import { appendAttachmentPathNotes } from "@soulstream/wire-schema/attachment-path-notes";
import { submitIntervention, SubmitInterventionHttpError, type SubmitInterventionResult } from "./submitIntervention";
import { submitResume } from "./submitResume";
import type { ReportSendContext } from '../../shared/persistent-report';
import type { ChatTransportResult } from "../../shared/optimistic/types";

/** Soul 서버의 MAX_MESSAGE_LENGTH과 일치 (인터벤션 메시지의 최대 길이) */
export const MAX_MESSAGE_LENGTH = 50_000;

export interface UseChatInputSendArgs {
  activeSessionKey: string | null;
  isFinished: boolean;
  fileUploadUrl?: string;
  uploadedPaths: string[];
  uploadedAttachments: PendingChatSendAttachment[];
  getPendingChatSend: (sessionId: string, id: string) => PendingChatSend | undefined;
  setPendingChatSend: (sessionId: string, pending: PendingChatSend) => void;
  removePendingChatSend: (sessionId: string, id: string) => void;
  clearDraft: (key: string) => void;
  setActiveSession: (key: string) => void;
  /** 전송 검증 통과 직후 호출: 입력창·첨부를 네트워크 응답 전에 비운다. */
  onBeforeSend?: (text: string) => void;
  /** 서버 요청이 성공적으로 응답했을 때 사용 로그를 정리한다. */
  onAfterSend: () => void;
  /** 실패 응답의 사용 로그를 유지한다. 입력창 복원에는 사용하지 않는다. */
  onSendFailure?: () => void;
  onRetry?: (sessionId: string, pending: PendingChatSend) => void;
  getMessageContext?: (text: string) => ReportSendContext;
}

export interface UseChatInputSendResult {
  error: string | null;
  /** 세션 전환 시 입력 오류를 지운다. 메시지 요청은 세션별 칸에 남긴다. */
  reset: () => void;
  send: (rawText: string) => Promise<void>;
  retry: (sessionId: string, pending: PendingChatSend) => Promise<void>;
  retryDelivery: (
    sessionId: string,
    message: { text: string; attachmentPaths: readonly string[] },
  ) => Promise<void>;
}

function getFailureReason(error: unknown, t: ReturnType<typeof useTranslation>["t"]): string {
  if (error instanceof SubmitInterventionHttpError) {
    const key = cardErrorTranslationKey(error.code);
    return t("ui.chat.sendFailed", { detail: key ? t(key) : error.detail ?? t("ui.chat.unknownError") });
  }
  return t("ui.chat.deliveryUnconfirmed");
}

export function useChatInputSend(args: UseChatInputSendArgs): UseChatInputSendResult {
  const { t, i18n } = useTranslation();
  const [error, setError] = useState<string | null>(null);

  const submitPending = useCallback((sessionId: string, pending: PendingChatSend) => {
    const attempt = async (): Promise<ChatTransportResult> => {
      if (!args.getPendingChatSend(sessionId, pending.id)) return { kind: "success" };
      let result: SubmitInterventionResult;
      try {
        const context = {
          sessionKey: sessionId,
          deliveryId: pending.id,
          language: resolveLanguage(i18n?.resolvedLanguage, [i18n?.language ?? ""]),
          text: pending.messageText,
          contextItems: pending.contextItems,
          attachmentPaths: pending.attachmentPaths.length > 0
            ? pending.attachmentPaths
            : undefined,
        };
        result = await (
          pending.mode === "resume" ? submitResume(context) : submitIntervention(context)
        );
      } catch (requestError) {
        return {
          kind: requestError instanceof TypeError ? "transient" : "permanent",
          message: getFailureReason(requestError, t),
        };
      }
      if (result.delivered === null) {
        return { kind: "permanent", message: t("ui.chat.deliveryUnconfirmed") };
      }
      const current = args.getPendingChatSend(sessionId, pending.id);
      if (result.reason === "card_question_answered") {
        args.removePendingChatSend(sessionId, pending.id);
      } else if (current?.persistentReportOperation) {
        args.setPendingChatSend(sessionId, { ...current, persistentReportOperation: { ...current.persistentReportOperation, acknowledged: true } });
      }
      args.onAfterSend();
      return { kind: "success", consumeWhen: result.consumeWhen };
    };
    return deliverChatMessage(sessionId, { deliveryId: pending.id, text: pending.messageText }, {
      attempt,
      failed: (reason, { ledger }) => {
        const current = args.getPendingChatSend(sessionId, pending.id);
        if (!current) return;
        args.setPendingChatSend(sessionId, {
          ...current,
          status: "failed",
          reason: ledger ? undefined : reason,
          ledgerFailed: ledger,
        });
        args.onSendFailure?.();
      },
    });
  }, [args, i18n, t]);

  const send = useCallback(
    async (rawText: string) => {
      const sessionId = args.activeSessionKey;
      const attachmentPaths = args.fileUploadUrl ? [...args.uploadedPaths] : [];
      if (!sessionId || (!rawText.trim() && attachmentPaths.length === 0)) return;

      const trimmed = rawText.trim();
      if (trimmed.length > MAX_MESSAGE_LENGTH) {
        setError(t("ui.chat.messageTooLong", { length: trimmed.length, limit: MAX_MESSAGE_LENGTH }));
        return;
      }

      const messageText = appendAttachmentPathNotes(trimmed, attachmentPaths);
      const pending: PendingChatSend = {
        id: globalThis.crypto.randomUUID(),
        status: "sending",
        text: trimmed,
        messageText,
        attachmentPaths,
        attachments: [...args.uploadedAttachments],
        mode: args.isFinished ? "resume" : "intervention",
        ...args.getMessageContext?.(trimmed),
      };

      setError(null);
      args.setPendingChatSend(sessionId, pending);
      args.clearDraft(sessionId);
      args.onBeforeSend?.(messageText);
      await submitPending(sessionId, pending);
    },
    [args, submitPending, t],
  );

  const retry = useCallback(async (sessionId: string, pending: PendingChatSend) => {
    const current = args.getPendingChatSend(sessionId, pending.id);
    if (current?.status !== "failed") return;
    const retrying: PendingChatSend = {
      ...current,
      id: current.ledgerFailed ? globalThis.crypto.randomUUID() : current.id,
      status: "sending",
      reason: undefined,
      ledgerFailed: undefined,
    };
    if (retrying.id !== current.id) args.removePendingChatSend(sessionId, current.id);
    args.setPendingChatSend(sessionId, retrying);
    args.onRetry?.(sessionId, retrying);
    await submitPending(sessionId, retrying);
  }, [args, submitPending]);

  const retryDelivery = useCallback(async (
    sessionId: string,
    message: { text: string; attachmentPaths: readonly string[] },
  ) => {
    if (sessionId !== args.activeSessionKey) return;
    const text = message.text.trim();
    const attachmentPaths = [...message.attachmentPaths];
    if (!text && attachmentPaths.length === 0) return;
    if (text.length > MAX_MESSAGE_LENGTH) {
      setError(t("ui.chat.messageTooLong", { length: text.length, limit: MAX_MESSAGE_LENGTH }));
      return;
    }
    const pending: PendingChatSend = {
      id: globalThis.crypto.randomUUID(),
      status: "sending",
      text,
      messageText: appendAttachmentPathNotes(text, attachmentPaths),
      attachmentPaths,
      attachments: [],
      mode: args.isFinished ? "resume" : "intervention",
      ...args.getMessageContext?.(text),
    };
    setError(null);
    args.setPendingChatSend(sessionId, pending);
    await submitPending(sessionId, pending);
  }, [args, submitPending, t]);

  const reset = useCallback(() => {
    setError(null);
  }, []);

  return { error, reset, send, retry, retryDelivery };
}
