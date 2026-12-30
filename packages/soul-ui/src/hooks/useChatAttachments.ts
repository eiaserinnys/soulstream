import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChatAttachmentRequestError,
  loadChatAttachments,
  projectChatAttachmentItems,
  type ChatAttachmentItem,
} from "../lib/chat-attachment-model";
import { useChatAttachmentLoader } from "./ChatAttachmentLoader";

export interface UseChatAttachmentsResult {
  items: ChatAttachmentItem[];
  loading: boolean;
  error: string | null;
  retryable: boolean;
  reload(): void;
}

export function useChatAttachments(input: {
  sessionId: string;
  eventId: number;
  enabled: boolean;
}): UseChatAttachmentsResult {
  const { sessionId, eventId, enabled } = input;
  const { t } = useTranslation();
  const loader = useChatAttachmentLoader();
  const [items, setItems] = useState<ChatAttachmentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const reload = useCallback(() => setReloadVersion((version) => version + 1), []);

  useEffect(() => {
    if (!enabled) {
      setItems(current => current.length ? [] : current);
      setLoading(false);
      setErrorKey(null);
      setRetryable(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setItems([]);
    setLoading(true);
    setErrorKey(null);
    setRetryable(false);

    const loaded: Promise<ChatAttachmentItem[]> = loader === null
      ? loadChatAttachments({ sessionId, eventId, signal: controller.signal })
        .then((projection) => projectChatAttachmentItems(projection))
      : loader({ sessionId, eventId, signal: controller.signal });

    void loaded
      .then((loadedItems) => {
        if (active) setItems(loadedItems);
      })
      .catch((requestError: unknown) => {
        if (active && !controller.signal.aborted) {
          setItems([]);
          setErrorKey(errorMessageKey(requestError));
          setRetryable(requestError instanceof ChatAttachmentRequestError
            ? requestError.networkError || requestError.status >= 500 && requestError.status < 600
            : requestError instanceof TypeError);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, eventId, loader, reloadVersion, sessionId]);

  return { items, loading, error: errorKey === null ? null : t(errorKey), retryable, reload };
}

function errorMessageKey(error: unknown): string {
  if (!(error instanceof ChatAttachmentRequestError)) return "shared.attachments.loadFailed";
  switch (error.status) {
    case 400:
    case 422:
      return "shared.attachments.invalid";
    case 401:
      return "shared.attachments.signInRequired";
    case 403:
      return "shared.attachments.forbidden";
    case 404:
      return "shared.attachments.notFound";
    case 503:
      return "shared.attachments.loadFailed";
    default:
      return error.status >= 500 && error.status < 600
        ? "shared.attachments.loadFailed"
        : "shared.attachments.invalid";
  }
}
