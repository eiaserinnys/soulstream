import type { NotificationCategory, NotificationPreferences } from "./notification_preferences.js";

const categories = {
  card_question: "need_to_intervene",
  card_blocked: "need_to_intervene",
  card_user_turn: "need_to_intervene",
  session_attention: "need_to_intervene",
  card_review: "ready_for_review",
  session_error: "errors_and_auth",
  claude_account_relogin: "errors_and_auth",
  audit_write_failed: "errors_and_auth",
  session_complete: "session_complete",
  activity_update: "activity_updates",
} as const satisfies Record<string, NotificationCategory>;

export type NotificationEvent = {
  readonly kind: keyof typeof categories;
  readonly recipientEmail?: string;
  readonly copy: (language: "ko" | "en" | "ja" | "zh-Hans") => { title: string; body: string };
  readonly actorEmail?: string;
  readonly refs: { readonly cardId?: string; readonly sessionId?: string; readonly folderId?: string };
  readonly dedupeKey?: string;
  readonly data: Readonly<Record<string, unknown>>;
};

export type NotificationMessage = {
  readonly title: string;
  readonly body: string;
  readonly data: Readonly<Record<string, unknown>>;
};

export interface NotificationChannel {
  send(email: string, message: NotificationMessage): Promise<boolean>;
}

type DispatcherOptions = {
  resolveRecipients(event: NotificationEvent): Promise<readonly string[]>;
  preferences(email: string): Promise<NotificationPreferences>;
  folderMuted(folderId: string): Promise<boolean>;
  render(event: NotificationEvent, email: string): Promise<NotificationMessage>;
  channels: readonly NotificationChannel[];
  warn(message: string, error: unknown): void;
};

const DEDUPE_WINDOW_MS = 60_000;

export class NotificationDispatcher {
  private readonly recent = new Map<string, number>();

  constructor(private readonly options: DispatcherOptions) {}

  async dispatch(event: NotificationEvent): Promise<boolean> {
    try {
      if (event.refs.folderId && await this.options.folderMuted(event.refs.folderId)) return false;
      const recipients = await this.options.resolveRecipients(event);
      const emails = new Set(recipients.map(email => email.trim().toLowerCase()).filter(Boolean));
      const results = await Promise.allSettled([...emails].map(email => this.deliver(event, email)));
      return results.map(result => {
        if (result.status === "fulfilled") return result.value;
        this.options.warn(`Notification delivery failed for ${event.kind}`, result.reason);
        return false;
      }).some(Boolean);
    } catch (error) {
      this.options.warn(`Notification dispatch failed for ${event.kind}`, error);
      return false;
    }
  }

  sweepExpired(now = Date.now()): number {
    for (const [key, expiresAt] of this.recent) {
      if (expiresAt <= now) this.recent.delete(key);
    }
    return this.recent.size;
  }

  private async deliver(event: NotificationEvent, email: string): Promise<boolean> {
    if (event.actorEmail?.trim().toLowerCase() === email) return false;
    const preferences = await this.options.preferences(email);
    if (!preferences.categories[categories[event.kind]]) return false;
    if (event.refs.folderId && preferences.mutedFolderIds.includes(event.refs.folderId)) return false;

    const key = event.dedupeKey === undefined ? undefined : JSON.stringify([email, event.dedupeKey]);
    const now = Date.now();
    if (key !== undefined && (this.recent.get(key) ?? 0) > now) return false;
    if (key !== undefined) this.recent.set(key, now + DEDUPE_WINDOW_MS);
    let delivered = false;
    try {
      const message = await this.options.render(event, email);
      const results = await Promise.allSettled(this.options.channels.map(async channel => channel.send(email, message)));
      for (const result of results) {
        if (result.status === "rejected") {
          this.options.warn(`Notification channel failed for ${event.kind}`, result.reason);
        } else {
          delivered ||= result.value;
        }
      }
      return delivered;
    } finally {
      if (!delivered && key !== undefined) this.recent.delete(key);
    }
  }
}
