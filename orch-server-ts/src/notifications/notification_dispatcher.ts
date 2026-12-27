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

export type NotificationAccess = (email: string, refs: NotificationEvent["refs"]) => Promise<boolean>;

type DispatcherOptions = {
  canRead: NotificationAccess;
  resolveRecipients(event: NotificationEvent): Promise<readonly string[]>;
  preferences(email: string): Promise<NotificationPreferences>;
  folderMuted(folderId: string): Promise<boolean>;
  render(event: NotificationEvent, email: string): Promise<NotificationMessage>;
  channels: readonly NotificationChannel[];
  warn(message: string, error: unknown): void;
};

const DEDUPE_WINDOW_MS = 60_000;

export class NotificationDispatcher {
  private readonly attentionInFlight = new Map<string, Promise<boolean>>();
  private readonly cardAttention = new Map<string, { generic: boolean; expiresAt: number }>();
  private readonly recent = new Map<string, number>();

  constructor(private readonly options: DispatcherOptions) {}

  async dispatch(event: NotificationEvent): Promise<boolean> {
    try {
      if (event.refs.folderId) {
        try {
          if (await this.options.folderMuted(event.refs.folderId)) return false;
        } catch (error) {
          if (event.kind !== "card_question") throw error;
          this.options.warn("Card question folder settings lookup failed", error);
        }
      }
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
    for (const [key, attention] of this.cardAttention) {
      if (attention.expiresAt <= now) this.cardAttention.delete(key);
    }
    return this.recent.size + this.cardAttention.size;
  }

  private async deliver(event: NotificationEvent, email: string): Promise<boolean> {
    if (event.actorEmail?.trim().toLowerCase() === email) return false;
    if (event.kind !== "audit_write_failed") {
      const preferences = await this.options.preferences(email);
      if (!preferences.categories[categories[event.kind]]) return false;
      if (event.refs.folderId && preferences.mutedFolderIds.includes(event.refs.folderId)) return false;
    }

    const generic = event.kind === "card_user_turn";
    const specific = event.kind === "card_review" || event.kind === "card_question" || event.kind === "card_blocked";
    if (!event.refs.cardId || (!generic && !specific)) return this.send(event, email, generic);

    const attentionKey = JSON.stringify([email, event.refs.cardId]);
    // Check the first delivery's outcome before deciding whether it covered the handoff.
    const prior = this.attentionInFlight.get(attentionKey);
    const pending = (prior ?? Promise.resolve(false))
      .catch(() => false)
      .then(() => this.send(event, email, generic, attentionKey));
    this.attentionInFlight.set(attentionKey, pending);
    try {
      return await pending;
    } finally {
      if (this.attentionInFlight.get(attentionKey) === pending) this.attentionInFlight.delete(attentionKey);
    }
  }

  private async send(event: NotificationEvent, email: string, generic: boolean, attentionKey?: string): Promise<boolean> {
    const { cardId, sessionId, folderId } = event.refs;
    if ((cardId || sessionId || folderId) && !await this.options.canRead(email, event.refs)) return false;
    const key = event.dedupeKey === undefined ? undefined : JSON.stringify([email, event.dedupeKey]);
    const now = Date.now();
    if (key !== undefined && (this.recent.get(key) ?? 0) > now) return false;
    const previous = attentionKey === undefined ? undefined : this.cardAttention.get(attentionKey);
    const attention = { generic, expiresAt: now + DEDUPE_WINDOW_MS };
    if (attentionKey !== undefined) {
      if (previous && previous.expiresAt > now && (generic || previous.generic)) {
        // A generic handoff can cover one concrete event. Subsequent concrete
        // events each need their own alert.
        if (!generic) this.cardAttention.set(attentionKey, attention);
        if (key !== undefined) this.recent.set(key, attention.expiresAt);
        return false;
      }
    }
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
      if (delivered && attentionKey !== undefined) this.cardAttention.set(attentionKey, attention);
      return delivered;
    } finally {
      if (!delivered && key !== undefined) this.recent.delete(key);
    }
  }
}
