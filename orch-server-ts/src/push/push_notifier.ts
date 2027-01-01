import { ExpoPushChannel } from "./expo_push_channel.js";
import { NotificationDispatcher, type NotificationChannel, type NotificationAccess } from "../notifications/notification_dispatcher.js";
import { normalizeNotificationPreferences, type NotificationPreferences } from "../notifications/notification_preferences.js";
import { asRecord } from "@soulstream/wire-schema/json-record";
import type { NodeRegistryEvent } from "../node/registry.js";
import type { CardNotification } from "../cards/card_dispatcher.js";
import type { PushNotificationData } from "@soulstream/wire-schema/push-notification";
import { clip } from "../session/persistent_report_service.js";
import type { NormalizedUserPreferences } from "../user/user_preferences_routes.js";
import type { PushRegistrationRepository } from "./push_routes.js";
import { SessionForegroundObserverTracker } from "./session_foreground_observer_tracker.js";

export { SessionForegroundObserverTracker } from "./session_foreground_observer_tracker.js";

export type PushDeviceToken = {
  readonly deviceId: string;
  readonly expoToken: string;
};

export type PushNotificationRepository = PushRegistrationRepository & {
  listTokens: (email: string) => Promise<readonly PushDeviceToken[]>;
};

export type PushSendResult = {
  readonly ok: boolean;
  readonly invalidToken: boolean;
  readonly error?: string;
};

export type PushNotificationProvider = {
  send: (
    token: string,
    title: string,
    body: string,
    data: Readonly<Record<string, unknown>>,
  ) => Promise<PushSendResult>;
};

export type PushNotificationCatalog = {
  findSessionFolderId: (
    sessionId: string,
  ) => Promise<string | null | undefined> | string | null | undefined;
  listFolders: () => Promise<readonly unknown[]> | readonly unknown[];
};

export type PushSessionReviewState = {
  readonly sessionType: string | null;
  readonly reviewRequired: boolean;
};

/**
 * 중앙 풀 계정은 노드에 매이지 않으므로 재로그인 알림 payload에 nodeId를 두지 않는다.
 * 알림 종류(`claude_account_relogin`)는 노드 로컬 계정 알림과 같다.
 */
export type ClaudeCentralAccountReloginPushData = {
  readonly kind: "claude_account_relogin";
  readonly accountId: string;
};

export type PushNotifierOptions = {
  readonly webNotifications?: NotificationChannel;
  readonly canRead: NotificationAccess;
  readonly canSeeClaudeAccount?: (email: string, id: string) => Promise<boolean>;
  readonly provider: PushNotificationProvider;
  readonly repository: PushNotificationRepository;
  readonly catalog: PushNotificationCatalog;
  /** Legacy event-path dependencies remain optional for callers that still provide them. */
  readonly sessionLookup?: (sessionId: string) => Record<string, unknown> | undefined;
  readonly loadSessionReviewState?: (
    sessionId: string,
  ) => Promise<PushSessionReviewState | undefined>;
  readonly resolveNodeEmail: (nodeId: string) => string | undefined;
  readonly loadNotificationPreferences?: (email: string) => Promise<NotificationPreferences>;
  readonly loadRecipientLanguage?: (email: string) => Promise<NormalizedUserPreferences["language"]>;
  readonly foregroundObservers?: SessionForegroundObserverTracker;
  readonly onInfo?: (event: PushNotificationLogEvent) => void;
  readonly onWarning: (message: string, error?: unknown) => void;
  readonly nowMs?: () => number;
};

export type PushNotificationLogEvent = {
  readonly action: "sent" | "suppressed";
  readonly session_id: string;
  readonly event_key: string;
  readonly notification_kind:
    | "session_ended"
    | "ask_user_question"
    | "exit_plan_mode"
    | "permission_prompt"
    | "tool_approval";
  readonly reason:
    | "notification_dispatched"
    | "duplicate_event_identity"
    | "review_state_unavailable"
    | "review_not_required"
    | "llm_session";
};

export const PUSH_EVENT_MAX_AGE_MS = 10 * 60_000;
const PUSH_BODY_MAX = 100;
const PUSH_TITLE_PREFIXES = {
  ko: { question: "확인 요청: ", request: "부탁: ", review: "검수 요청: " },
  en: { question: "Question: ", request: "Request: ", review: "Review requested: " },
  ja: { question: "質問：", request: "依頼：", review: "レビュー依頼：" },
  "zh-Hans": { question: "问题：", request: "请求：", review: "审核请求：" },
} satisfies Record<NonNullable<NormalizedUserPreferences["language"]>, Record<"question" | "request" | "review", string>>;
type PushLanguage = keyof typeof PUSH_TITLE_PREFIXES;

const CARD_INTERVENTION_PREFIXES = {
  ko: { blocked: "카드 막힘: ", user_turn: "응답 필요: " },
  en: { blocked: "Card blocked: ", user_turn: "Your input is needed: " },
  ja: { blocked: "カードがブロックされました：", user_turn: "入力が必要です：" },
  "zh-Hans": { blocked: "卡片受阻：", user_turn: "需要你的回复：" },
} satisfies Record<PushLanguage, Record<"blocked" | "user_turn", string>>;

const SESSION_COPY = {
  ko: { complete: "세션 완료", activity: "새 활동", error: "세션 오류", input: "입력 요청", plan: "계획 승인 요청", approval: "승인 요청", open: "Soulstream에서 자세한 내용을 확인하세요." },
  en: { complete: "Session complete", activity: "New activity", error: "Session failed", input: "Input requested", plan: "Plan approval requested", approval: "Approval requested", open: "Open Soulstream for details." },
  ja: { complete: "セッション完了", activity: "新しいアクティビティ", error: "セッションエラー", input: "入力が必要です", plan: "計画の承認が必要です", approval: "承認が必要です", open: "Soulstream で詳細を確認してください。" },
  "zh-Hans": { complete: "会话完成", activity: "新动态", error: "会话出错", input: "需要输入", plan: "需要批准计划", approval: "需要批准", open: "在 Soulstream 中查看详情。" },
};

const RELOGIN_COPY = {
  ko: {
    title: "클로드 계정 다시 로그인 필요",
    nodeBody: (nodeId, email) => `${nodeId}의 ${email} 계정 자격 갱신이 끊겼습니다. 설정에서 다시 로그인해 주세요.`,
    centralBody: (email) => `중앙 풀의 ${email} 계정 자격 갱신이 끊겼습니다. 설정에서 다시 로그인해 주세요.`,
  },
  en: {
    title: "Sign in to the Claude account again",
    nodeBody: (nodeId, email) => `The credentials for ${email} on ${nodeId} could no longer be renewed. Sign in again in Settings.`,
    centralBody: (email) => `The credentials for ${email} in the central pool could no longer be renewed. Sign in again in Settings.`,
  },
  ja: {
    title: "Claude アカウントへの再ログインが必要です",
    nodeBody: (nodeId, email) => `${nodeId} の ${email} の認証情報を更新できなくなりました。設定から再ログインしてください。`,
    centralBody: (email) => `中央プールの ${email} の認証情報を更新できなくなりました。設定から再ログインしてください。`,
  },
  "zh-Hans": {
    title: "需要重新登录 Claude 账号",
    nodeBody: (nodeId, email) => `${nodeId} 上的 ${email} 账号凭据无法续期。请在设置中重新登录。`,
    centralBody: (email) => `中央账号池中的 ${email} 账号凭据无法续期。请在设置中重新登录。`,
  },
} satisfies Record<PushLanguage, {
  title: string;
  nodeBody: (nodeId: string, email: string) => string;
  centralBody: (email: string) => string;
}>;

export type AuditFailureKind = "write" | "prepare";

const AUDIT_PREPARE_FAILURE_COPY = {
  ko: {
    title: "다음 달 감사 기록 준비 실패",
    body: "다음 달 감사 기록 파티션이 준비되지 않았습니다. 이대로 달이 바뀌면 저장과 로그인이 막힐 수 있으니 서버 로그를 확인해 주세요.",
  },
  en: {
    title: "Next month's audit log preparation failed",
    body: "The audit log partition for next month was not prepared. When the month changes, saves and sign-ins may be blocked. Check the server log.",
  },
  ja: {
    title: "翌月の監査記録の準備に失敗しました",
    body: "翌月の監査記録パーティションが準備されていません。このまま月が変わると、保存とログインがブロックされるおそれがあります。サーバーログを確認してください。",
  },
  "zh-Hans": {
    title: "下月审计记录准备失败",
    body: "下月的审计记录分区尚未准备。若月份变更，保存和登录可能被阻止。请查看服务器日志。",
  },
} satisfies Record<PushLanguage, { title: string; body: string }>;

export type CardQuestionPushInput = {
  ownerEmail: string;
  actorEmail?: string;
  cardId: string;
  questionId: string;
  folderId: string;
  cardTitle: string;
  question: string;
  questionTitle?: string | null;
  questionKind?: "choice" | "request" | null;
};
function cardQuestionPushTitle(input: CardQuestionPushInput, prefixes: typeof PUSH_TITLE_PREFIXES.ko): string {
  const title = typeof input.questionTitle === "string" && input.questionTitle.trim() !== "" ? input.questionTitle : null;
  if (title === null) return prefixes.question + clip(input.cardTitle, 24);
  return (input.questionKind === "request" ? prefixes.request : prefixes.question) + title;
}

export class PushNotifier {
  private readonly dispatcher: NotificationDispatcher;
  private readonly pending = new Set<Promise<void>>();
  private readonly warn: (message: string, error?: unknown) => void;
  private readonly nowMs: () => number;
  private closed = false;

  constructor(private readonly options: PushNotifierOptions) {
    this.warn = options.onWarning;
    this.nowMs = options.nowMs ?? Date.now;
    this.dispatcher = new NotificationDispatcher({
      canRead: options.canRead,
      resolveRecipients: async event => event.recipientEmail ? [event.recipientEmail] : [],
      preferences: async email => options.loadNotificationPreferences
        ? options.loadNotificationPreferences(email)
        : normalizeNotificationPreferences(undefined),
      folderMuted: folderId => this.folderExcludes(folderId),
      render: async (event, email) => ({
        ...event.copy(await this.recipientLanguage(email)),
        data: event.data,
      }),
      channels: [new ExpoPushChannel(options, this.warn), ...(options.webNotifications ? [options.webNotifications] : [])],
      warn: this.warn,
    });
  }

  async notifyAuditFailure(email: string, failure: AuditFailureKind): Promise<boolean> {
    if (this.closed) return false;
    return this.trackSend(this.sendToEmail(email, language => failure === "prepare"
      ? AUDIT_PREPARE_FAILURE_COPY[language]
      : { title: "Audit log write failed",
        body: "Some audit events could not be saved. Check the server log for details." },
      { kind: "audit_write_failed" }));
  }

  async notifyCard(input: CardNotification, recipientEmail: string, actorEmail?: string): Promise<boolean> {
    if (this.closed || input.kind === "question" || !recipientEmail) return false;
    const cardKind = input.kind;
    const kind = cardKind === "review" ? "card_review"
      : cardKind === "blocked" ? "card_blocked" : "card_user_turn";
    return this.trackSend(this.dispatcher.dispatch({
      kind,
      recipientEmail,
      actorEmail,
      refs: { cardId: input.cardId, folderId: input.folderId },
      dedupeKey: input.operationId ? `card-operation:${input.operationId}` : undefined,
      copy: language => {
        const prefix = cardKind === "review" ? PUSH_TITLE_PREFIXES[language].review : CARD_INTERVENTION_PREFIXES[language][cardKind];
        const title = prefix + input.title;
        return { title, body: title };
      },
      data: { kind, cardId: input.cardId, folderId: input.folderId },
    }));
  }

  notifySession(input: {
    kind: "session_attention" | "session_error" | "session_complete" | "activity_update";
    actorEmail?: string;
    email: string;
    sessionId: string;
    cardId?: string;
    attentionKind?: string;
    folderId?: string;
    dedupeKey: string;
    title: string;
    body: string;
  }): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return this.trackSend(this.dispatcher.dispatch({
      kind: input.kind,
      recipientEmail: input.email,
      actorEmail: input.actorEmail,
      refs: { sessionId: input.sessionId, cardId: input.cardId, folderId: input.folderId },
      dedupeKey: input.dedupeKey,
      copy: language => {
        const titles = SESSION_COPY[language];
        if (input.kind === "session_complete") return { title: titles.complete, body: titles.open };
        if (input.kind === "activity_update") return { title: titles.activity, body: input.body };
        const title = input.kind === "session_error" ? titles.error
          : input.attentionKind === "input_request" ? titles.input
          : input.attentionKind === "exit_plan_mode" ? titles.plan : titles.approval;
        return { title, body: input.kind === "session_error" ? titles.open : input.body };
      },
      data: { kind: input.kind, sessionId: input.sessionId, cardId: input.cardId, folderId: input.folderId },
    }));
  }

  /** Session events continue to update in-app state through their existing SSE path. */
  accept(events: readonly NodeRegistryEvent[]): void {
    void events;
  }

  async notifyCardQuestion(input: CardQuestionPushInput): Promise<boolean> {
    if (this.closed || !input.ownerEmail.trim()) return false;
    return this.trackSend(this.notifyCardQuestionOwner(input));
  }

  private async notifyCardQuestionOwner(input: CardQuestionPushInput): Promise<boolean> {
    const email = input.ownerEmail.trim();
    return this.sendToEmail(
      email,
      language => ({
        title: cardQuestionPushTitle(input, PUSH_TITLE_PREFIXES[language]),
        body: truncate(input.question, PUSH_BODY_MAX),
      }),
      {
        kind: "card_question",
        cardId: input.cardId,
        questionId: input.questionId,
        folderId: input.folderId,
      },
      input.actorEmail,
    );
  }

  /** 노드 로컬 계정의 재로그인 알림. 노드 소유자에게 보낸다. */
  async notifyClaudeAccountRelogin(input: {
    nodeId: string;
    accountId: string;
    accountEmail: string;
  }): Promise<boolean> {
    if (this.closed) return false;
    return this.trackSend(this.sendToUser(input.nodeId, {
      message: (language) => {
        const copy = RELOGIN_COPY[language];
        return { title: copy.title, body: copy.nodeBody(input.nodeId, input.accountEmail) };
      },
      kind: "claude_account_relogin", nodeId: input.nodeId, accountId: input.accountId,
    }));
  }

  /** 중앙 풀 계정의 재로그인 알림. 계정이 노드에 매이지 않으므로 소유자에게 보낸다. */
  async notifyCentralClaudeAccountRelogin(input: {
    ownerEmail: string | undefined;
    accountId: string;
    accountEmail: string;
  }): Promise<boolean> {
    if (this.closed) return false;
    const email = input.ownerEmail?.trim();
    if (!email) {
      this.warn(
        "Claude central account relogin notification dropped: "
          + "no orchestrator owner email configured",
      );
      return false;
    }
    return this.trackSend(this.sendToEmail(email, language => {
      const copy = RELOGIN_COPY[language];
      return { title: copy.title, body: copy.centralBody(input.accountEmail) };
    }, { kind: "claude_account_relogin", accountId: input.accountId }));
  }

  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
  }

  getStats(): {
    toolInputs: number;
    notificationEvents: number;
    pendingSends: number;
  } {
    return {
      toolInputs: 0,
      notificationEvents: 0,
      pendingSends: this.pending.size,
    };
  }

  sweepExpired(nowMs = this.nowMs()): {
    toolInputs: number;
    notificationEvents: number;
    total: number;
  } {
    const notificationEvents = this.dispatcher.sweepExpired(nowMs);
    return { toolInputs: 0, notificationEvents, total: notificationEvents };
  }

  private async recipientLanguage(email: string): Promise<PushLanguage> {
    try {
      const language = await this.options.loadRecipientLanguage?.(email);
      return language ?? "ko";
    } catch (error) {
      this.warn(`Push language lookup failed for ${email}`, error);
      return "ko";
    }
  }

  private async folderExcludes(folderId: string): Promise<boolean> {
    const folders = await this.options.catalog.listFolders();
    return folders.some((folder) => {
      const record = asRecord(folder);
      const settings = asRecord(record?.settings);
      return record?.id === folderId && settings?.excludeFromNotification === true;
    });
  }

  private async sendToUser(
    nodeId: string,
    { message, ...data }: PushNotificationData & { message: (language: PushLanguage) => { title: string; body: string } },
  ): Promise<boolean> {
    const email = this.options.resolveNodeEmail(nodeId)?.trim();
    if (!email) return false;
    return this.sendToEmail(email, message, data);
  }

  private async sendToEmail(
    email: string,
    copy: (language: PushLanguage) => { title: string; body: string },
    data: PushNotificationData | ClaudeCentralAccountReloginPushData | { kind: "audit_write_failed" },
    actorEmail?: string,
  ): Promise<boolean> {
    if (data.kind !== "card_review" && data.kind !== "card_question" &&
        data.kind !== "claude_account_relogin" && data.kind !== "audit_write_failed") return false;
    if (data.kind === "claude_account_relogin" && this.options.canSeeClaudeAccount &&
        !await this.options.canSeeClaudeAccount(email, data.accountId)) return false;
    return this.dispatcher.dispatch({
      kind: data.kind,
      recipientEmail: email,
      actorEmail,
      refs: {
        folderId: "folderId" in data ? data.folderId : undefined,
        cardId: "cardId" in data ? data.cardId : undefined,
      },
      copy,
      data,
    });
  }

  private trackSend(send: Promise<boolean>): Promise<boolean> {
    const tracked = send.catch((error: unknown) => {
      this.warn("Push notification send failed", error);
      return false;
    });
    const pending = tracked.then(() => undefined);
    this.pending.add(pending);
    void pending.then(() => this.pending.delete(pending));
    return tracked;
  }
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  let text = value.slice(0, maxLength - 1).trimEnd();
  const lastSpace = text.lastIndexOf(" ");
  if (lastSpace > (maxLength - 1) * 0.6) text = text.slice(0, lastSpace);
  return `${text}…`;
}
