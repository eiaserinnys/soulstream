// 카드 #1871: PAS 결재형 보고 창의 웹판과 앱판이 함께 쓰는 순수 선언.
// 웹과 앱이 서로 다른 카드 타입(CardComment, CardQuestion, Agenda)을 쓰므로 그 자리는 타입 매개변수로 받는다.
// 앱 번들이 읽으므로 import 없이 둔다.

/** 보고 창이 다루는 안건의 종류. 데이터로 가른다. */
export type AgendaKind = "question" | "request" | "review" | "blocked" | "running" | "verifying" | "done";
export function agendaKindLabel(kind: AgendaKind, t: (key: string) => string): string {
  return t(`persistent.thread.kind.${kind}`);
}

/** 안건 하나에서 이 묶음이 읽는 것은 미뤄 둔 시각뿐이다. */
interface Snoozable { snoozedUntil: number | null }

export interface RailGroups<A> {
  pending: A[];
  running: A[];
  snoozed: A[];
  holdCount: number;
}

/** 미루기 시각이 지나 결재 대기로 돌아올 다음 순간(ms). 없으면 null. */
export function nextSnoozeReturn(agendas: readonly Snoozable[], now: number): number | null {
  const later = agendas.flatMap(agenda => agenda.snoozedUntil !== null && agenda.snoozedUntil > now ? [agenda.snoozedUntil] : []);
  return later.length ? Math.min(...later) : null;
}

export type SnoozeOptionId = "hour" | "evening" | "tomorrow" | "three-days";
export interface SnoozeOption { id: SnoozeOptionId; at: number }

/** 지역 시각 기준 미루기 선택지. 지금이 18시 뒤면 「오늘 저녁」은 뺀다. */
export function snoozeOptions(now: Date): SnoozeOption[] {
  const at = (days: number, hour: number) => {
    const target = new Date(now);
    target.setDate(target.getDate() + days);
    target.setHours(hour, 0, 0, 0);
    return target.getTime();
  };
  return [
    { id: "hour" as const, at: now.getTime() + 60 * 60 * 1000 },
    ...(now.getHours() < 18 ? [{ id: "evening" as const, at: at(0, 19) }] : []),
    { id: "tomorrow" as const, at: at(1, 9) },
    { id: "three-days" as const, at: at(3, 9) },
  ];
}

export type MilestoneTone = "now" | "status" | "delegate";
export interface CardProgressEntry { sessionId: string; eventId: number; startedAt: string; at: string; text: string; truncated: boolean }
export interface CardProgressMilestone { id: string; at: string; text: string | null; ask: string | null; turn: string | null; system?: unknown }
export interface CardProgressBundle { milestone: CardProgressMilestone | null; entries: CardProgressEntry[] }
export interface CardProgress { cardId: string; sessionIds: string[]; bundles: CardProgressBundle[] }
/** 스레드의 한 덩이. 커멘트와 질문의 타입은 쓰는 쪽(웹, 앱)의 카드 타입을 받는다. */
export type ThreadItem<Comment, Question, Report = unknown> =
  | { id: string; at: number; kind: "request" }
  | { id: string; at: number; kind: "milestone"; tone: MilestoneTone; text: string }
  | { id: string; at: number; kind: "comments"; comments: Comment[] }
  | { id: string; at: number; kind: "question"; question: Question }
  | { id: string; at: number; kind: "report"; report: Report }
  | { id: string; at: number; kind: "progress"; entries: CardProgressEntry[]; latest: boolean };

export function addProgressMilestones<C, Q, R>(items: ThreadItem<C, Q, R>[], progress: CardProgress | undefined,
  milestoneText: (milestone: CardProgressMilestone) => string): void {
  for (const { milestone, entries } of progress?.bundles ?? []) {
    if (!milestone || !entries.length || items.some(item => item.kind === "milestone" && item.id === milestone.id)) continue;
    const text = milestoneText(milestone).trim();
    if (text) items.push({ id: milestone.id, at: Date.parse(milestone.at) || 0, kind: "milestone", tone: "now", text });
  }
}

export function insertProgress<C, Q, R>(thread: ThreadItem<C, Q, R>[], progress: CardProgress | undefined): ThreadItem<C, Q, R>[] {
  const bundles = progress?.bundles ?? [];
  for (const [index, bundle] of bundles.entries()) {
    if (!bundle.entries.length) continue;
    const milestone = bundle.milestone;
    let position = milestone ? thread.findIndex(item => item.kind === "milestone" && item.id === milestone.id) : thread.findIndex(item => item.kind === "request");
    if (milestone && position < 0) {
      const at = Date.parse(milestone.at) || 0;
      position = thread.findIndex(item => item.at > at);
      if (position < 0) position = thread.length;
      position -= 1;
    }
    thread.splice(position + 1, 0, { id: `progress:${milestone?.id ?? "request"}`, at: Date.parse(bundle.entries[0].at) || 0,
      kind: "progress", entries: bundle.entries, latest: index === bundles.length - 1 });
  }
  return thread;
}

/** 항목 지시 글 머리. 서버가 질문 글타래와 항목을 함께 받지 않으므로 질문이 열려 있으면 글에 번호를 적는다. */
export function itemInstructionBody(itemId: number, text: string): string {
  return `${itemId}번 항목: ${text}`; // i18n-ignore: 카드 커멘트로 저장되어 에이전트가 읽는 글
}

export interface ProcessedAgenda<A> { agenda: A; label: string }
/** 되돌리기 줄에 쓰는 기록. 완료와 보류는 기존 5초 되돌리기 훅이, 답변 미루기는 컨트롤러가 맡는다. */
export interface SnoozeUndo { cardId: string; number: number | null; expiresAt: number }
export type ThreadLoad = "loading" | "ready" | "error";
export type SendMode = "comment" | "ask" | "answer";

export type TimelineWorkGroup<T> = T | { id: string; kind: "work-group"; items: T[]; earlier?: boolean };
export function groupTimelineWork<T extends { id: string; kind: string }>(items: readonly T[], activeIds: ReadonlySet<string>): TimelineWorkGroup<T>[] {
  const result: TimelineWorkGroup<T>[] = [];
  let pending: T[] = [];
  const flush = () => {
    if (pending.length === 1) result.push(pending[0]);
    else if (pending.length > 1) result.push({ id: `work:${pending[0].id}`, kind: "work-group", items: pending });
    pending = [];
  };
  for (const item of items) {
    if (activeIds.has(item.id)) continue;
    if (item.kind === "milestone" || item.kind === "progress") pending.push(item);
    else { flush(); result.push(item); }
  }
  if (pending.length >= 5) {
    let lastProgress = -1;
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].kind === "progress") { lastProgress = i; break; }
    const tailStart = lastProgress < 0 ? pending.length - 3 : Math.min(pending.length - 3, lastProgress);
    const front = pending.slice(0, tailStart);
    if (front.length === 1) result.push(front[0]);
    else if (front.length > 1) result.push({ id: `work:${front[0].id}`, kind: "work-group", items: front, earlier: true });
    result.push(...pending.slice(tailStart));
  } else result.push(...pending);
  return result;
}

export function activeSessionTree<T extends { sessionId: string; callerSessionId: string | null; status: string }>(sessions: readonly T[], assigneeId: string | null | undefined): { session: T; depth: number }[] {
  const byId = new Map(sessions.map(session => [session.sessionId, session]));
  const included = new Set<string>();
  if (assigneeId && byId.has(assigneeId)) included.add(assigneeId);
  for (const session of sessions) {
    if (session.status !== "running") continue;
    let current: T | undefined = session;
    const path = new Set<string>();
    while (current && !path.has(current.sessionId)) {
      path.add(current.sessionId);
      if (current.sessionId === assigneeId) { for (const id of path) included.add(id); break; }
      current = current.callerSessionId ? byId.get(current.callerSessionId) : undefined;
    }
  }
  const result: { session: T; depth: number }[] = [];
  const visit = (id: string, depth: number) => {
    const session = byId.get(id);
    if (!session || !included.has(id)) return;
    result.push({ session, depth });
    for (const child of sessions) if (child.callerSessionId === id && child.sessionId !== id) visit(child.sessionId, depth + 1);
  };
  if (assigneeId) visit(assigneeId, 0);
  return result;
}
