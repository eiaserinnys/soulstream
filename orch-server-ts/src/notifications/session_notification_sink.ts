import { asRecord } from "@soulstream/wire-schema/json-record";
import type { NodeRegistryEvent } from "../node/registry.js";
import type { PushNotifier } from "../push/push_notifier.js";
import { DELIVERY_MAX_AGE_MS } from "../control_plane/repositories/session_delivery_retry_policy.js";

type SessionRecipient = {
  email: string | null;
  folderId?: string;
  cardId?: string;
  ownsFailure: boolean;
  child: boolean;
};

export function createSessionNotificationSink(options: {
  resolveSession(sessionId: string, terminationEventId?: number): Promise<SessionRecipient | null>;
  findFolder(sessionId: string): Promise<string | null | undefined> | string | null | undefined;
  notifier: Pick<PushNotifier, "notifySession">;
}) {
  const recentWebhookFailures = new Map<string, number>();
  return async (events: readonly NodeRegistryEvent[]): Promise<void> => {
    for (const event of events) {
      if (event.type !== "node_session_session_updated" || !event.committedIngress) continue;
      const { agentSessionId: sessionId, last_event_id: eventId, status } = event.data;
      if (typeof sessionId !== "string" || typeof eventId !== "number") continue;
      const delta = asRecord(event.data.pending_attentions_delta);
      const terminationId = event.data.termination_event_id;
      const error = status === "error" && (event.refusedWebhookIds?.length ||
        (!event.waitingForWebhookRetry && event.data.termination_reason !== "limit_hit")) &&
        typeof terminationId === "number" && terminationId === event.appliedEventId;
      const complete = status === "completed" && typeof terminationId === "number" && terminationId === event.appliedEventId;
      if (!delta && !error && !complete && !event.activity) continue;
      const recipient = await options.resolveSession(sessionId, complete || error ? terminationId : undefined);
      if (!recipient?.email) continue;
      const folderId = recipient.folderId ?? await options.findFolder(sessionId) ?? undefined;
      const target = { email: recipient.email, sessionId, folderId, cardId: recipient.cardId };
      for (const entry of Object.values(delta ?? {})) {
        const attention = asRecord(asRecord(entry)?.value);
        if (!attention || typeof attention.id !== "string" ||
            typeof attention.title !== "string" || typeof attention.body !== "string") continue;
        await options.notifier.notifySession({
          ...target, kind: "session_attention",
          dedupeKey: `attention:${sessionId}:${attention.id}:${eventId}`,
          title: attention.title, body: attention.body,
          attentionKind: typeof attention.kind === "string" ? attention.kind : undefined,
        });
      }
      if (recipient.child && !recipient.cardId) continue;
      if (event.activity) {
        await options.notifier.notifySession({
          ...target, kind: "activity_update", actorEmail: event.activity.actorEmail,
          dedupeKey: `activity:${sessionId}:${event.activity.eventId}`,
          title: "", body: event.activity.body,
        });
      }
      if (complete) {
        await options.notifier.notifySession({
          ...target, kind: "session_complete", dedupeKey: `session-complete:${sessionId}:${terminationId}`,
          title: "", body: "",
        });
      }
      if (!error || recipient.ownsFailure) continue;
      if (event.refusedWebhookIds?.length) {
        const now = Date.now();
        for (const [key, expires] of recentWebhookFailures) {
          if (expires > now) break;
          recentWebhookFailures.delete(key);
        }
        for (const deliveryId of event.refusedWebhookIds) {
          const key = JSON.stringify([recipient.email, deliveryId]);
          if (recentWebhookFailures.has(key)) continue;
          recentWebhookFailures.set(key, now + DELIVERY_MAX_AGE_MS);
          await options.notifier.notifySession({
            ...target, kind: "session_error", dedupeKey: `webhook-failure:${deliveryId}`,
            title: "Session failed", body: "Open Soulstream for details.",
          });
        }
      } else {
        await options.notifier.notifySession({
          ...target, kind: "session_error", dedupeKey: `session-error:${sessionId}:${terminationId}`,
          title: "Session failed", body: "Open Soulstream for details.",
        });
      }
    }
  };
}
