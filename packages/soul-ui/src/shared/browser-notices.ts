import type { SessionNotice } from "@soulstream/wire-schema/session-feed-contract";
import type { SoulSSEEvent } from "./types";
import { intlLocale } from "@soulstream/i18n";
import { formatRetryingErrorHistory } from "./sse-events";
import { formatRateLimitNotice } from "../lib/rate-limit-notice";
import { getSystemTimezone } from "../hooks/useAtomPublicUrl";
import type { FlattenTreeText } from "../lib/flatten-tree";

const MAX_PENDING_BROWSER_NOTICES = 100;

function truncate(value: string, length = 100): string {
  return value.length > length ? `${value.slice(0, length - 3)}...` : value;
}

function rateLimitNoticeBody(
  message: string,
  rateLimitType: string | undefined,
  resetsAt: string | undefined,
  { t, language }: FlattenTreeText,
): string {
  const formatted = formatRateLimitNotice(message, rateLimitType, resetsAt, Date.now(), intlLocale(language), t, getSystemTimezone());
  if (formatted === message) return truncate(message);
  const details = formatted.slice(message.length);
  return `${truncate(message)}${details}`;
}

export function detailEventToSessionNotice(
  event: SoulSSEEvent,
  eventId: number,
  sessionId: string | null,
  text: FlattenTreeText,
): SessionNotice | null {
  if (!sessionId || !Number.isFinite(eventId) || eventId <= 0) return null;
  const common = {
    id: `${sessionId}:${eventId}`,
    sourceEventId: eventId,
    sessionId,
    createdAt: new Date().toISOString(),
  } as const;
  switch (event.type) {
    case "complete":
      return { ...common, kind: "terminal", title: "✅ Session Complete", body: truncate(event.result || "Session completed successfully") };
    case "error": {
      if (event.will_retry === true) {
        return {
          ...common,
          kind: "error",
          title: text.t("shared.chat.reconnectedNotice"),
          body: truncate(formatRetryingErrorHistory(event.message, text.t)),
        };
      }
      const message = event.message || "An error occurred";
      return {
        ...common,
        kind: "error",
        title: "❌ Session Error",
        body: rateLimitNoticeBody(
          message,
          event.rate_limit_type,
          event.resets_at,
          text,
        ),
      };
    }
    case "intervention_sent":
      return { ...common, kind: "intervention", title: `✋ Intervention (${event.user})`, body: truncate(event.text) };
    case "session_notification":
      return {
        ...common,
        kind: "response_wait",
        title: "Soul Dashboard",
        body: rateLimitNoticeBody(event.text, event.rate_limit_type, event.resets_at, text),
      };
    case "claude_runtime_notification":
      return {
        ...common,
        kind: "runtime_notification",
        title: event.title ?? event.notification_type ?? "Runtime Notification",
        body: truncate(event.message),
      };
    default:
      return null;
  }
}

export function appendBrowserNotices(
  current: readonly SessionNotice[],
  incoming: readonly SessionNotice[],
): SessionNotice[] {
  if (incoming.length === 0) return current as SessionNotice[];
  const seen = new Set(current.map((notice) => notice.id));
  const additions = incoming.filter((notice) => {
    if (seen.has(notice.id)) return false;
    seen.add(notice.id);
    return true;
  });
  if (additions.length === 0) return current as SessionNotice[];
  return [...current, ...additions].slice(-MAX_PENDING_BROWSER_NOTICES);
}
