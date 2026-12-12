import { ApiHttpError } from '../api/clientCore';
import { translate } from '../i18n/appI18n';

function cardErrorTranslationKey(code?: string, reason?: string): string | undefined {
  switch (code) {
    case 'CARD_QUESTION_OPTION_INVALID': return 'cards:requestReason.questionOption';
    case 'CARD_QUESTION_CLOSED': return 'cards:requestReason.questionClosed';
    case 'CARD_QUESTION_REPLY_FAILED': return 'cards:requestReason.questionReplyFailed';
    case 'INVALID_CARD_REQUEST':
      switch (reason) {
        case 'comment_empty': return 'cards:requestReason.commentEmpty';
        case 'comment_upload_unavailable': return 'cards:requestReason.commentUploadUnavailable';
        case 'message_empty': return 'cards:requestReason.messageEmpty';
        case 'message_session_missing': return 'cards:requestReason.messageSessionMissing';
        case 'message_delivery_unavailable': return 'cards:requestReason.messageDeliveryUnavailable';
      }
  }
  return undefined;
}

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;

function serverFailure(error: ApiHttpError): { code?: string; reason?: string; message?: string } {
  try {
    const payload = JSON.parse(error.body);
    const detail = payload?.detail;
    const envelope = detail?.error ?? payload?.error ?? payload;
    return {
      code: text(envelope?.code),
      reason: text(envelope?.reason),
      message: text(envelope?.message) ?? text(detail) ?? text(detail?.message) ?? text(payload?.error) ?? text(payload?.message),
    };
  } catch { return {}; }
}

export function cardErrorText(cause: unknown, fallback?: string): string {
  if (cause instanceof ApiHttpError) {
    const failure = serverFailure(cause);
    const key = cardErrorTranslationKey(failure.code, failure.reason);
    if (key) return translate(key);
    if (failure.message) return failure.message;
  }
  if (cause instanceof Error && cause.message) return cause.message;
  return fallback ?? String(cause);
}
