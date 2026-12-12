import { useTranslation } from "react-i18next";
import { Bell, DatabaseZap, Radio } from "lucide-react";

import type {
  ClaudeRuntimeNotificationView,
  ClaudeRuntimeRemoteTriggerView,
} from "../lib/claude-runtime-projection";
import type { ClaudeRuntimeSignalsView } from "./claude-runtime-signals";

export function ClaudeRuntimeSignalRows({
  signals,
  tone = "default",
}: {
  signals: ClaudeRuntimeSignalsView;
  tone?: "default" | "calm";
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      {signals.notifications.map((notification) => (
        <NotificationRow key={notification.notificationId} notification={notification} />
      ))}
      {signals.remoteTriggers.map((trigger) => (
        <RemoteTriggerRow key={trigger.triggerId} trigger={trigger} />
      ))}
      {signals.mirror ? (
        <div
          data-testid="runtime-signals-mirror-error"
          className={`rounded-floor border p-2 ${
            tone === "calm"
              ? "chat-tone-danger-panel"
              : "border-destructive/40 bg-destructive/5"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <DatabaseZap className={`size-3.5 shrink-0 ${
              tone === "calm" ? "chat-tone-danger-text" : "text-destructive"
            }`} />
            <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${
              tone === "calm" ? "chat-tone-danger" : "bg-destructive/10 text-destructive-foreground"
            }`}>
              {t("ui.runtime.mirror")}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {signals.mirror.transcriptSessionId
                ?? signals.mirror.projectKey
                ?? signals.mirror.sessionId
                ?? "transcript"}
            </span>
            <span className="ml-auto text-[11px] text-muted-foreground">
              {signals.mirror.errorCount}
            </span>
          </div>
          {signals.mirror.lastError ? (
            <div className={`mt-1 line-clamp-2 text-xs ${
              tone === "calm" ? "chat-tone-danger-text" : "text-destructive"
            }`}>
              {signals.mirror.lastError}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function NotificationRow({ notification }: { notification: ClaudeRuntimeNotificationView }) {
  return (
    <div className="rounded-floor border border-border bg-muted/20 p-2">
      <div className="flex min-w-0 items-center gap-2">
        <Bell className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="rounded-full bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">
          {notification.notificationType ?? notification.key ?? notification.source}
        </span>
        <span className="truncate text-xs font-medium">
          {notification.title ?? notification.message}
        </span>
      </div>
      {notification.title && notification.message !== notification.title ? (
        <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
          {notification.message}
        </div>
      ) : null}
    </div>
  );
}

function RemoteTriggerRow({ trigger }: { trigger: ClaudeRuntimeRemoteTriggerView }) {
  const { t } = useTranslation();
  const label = trigger.originName
    ?? trigger.originFrom
    ?? trigger.triggerType
    ?? trigger.source;
  return (
    <div className="rounded-floor border border-border bg-muted/20 p-2">
      <div className="flex min-w-0 items-center gap-2">
        <Radio className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="rounded-full bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">
          {t("ui.runtime.remote")}
        </span>
        <span className="truncate text-xs font-medium">{label}</span>
      </div>
      {trigger.prompt ? (
        <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
          {trigger.prompt}
        </div>
      ) : null}
    </div>
  );
}
