import { translate } from '../i18n/appI18n';
// 카드 #1871: PAS 결재형 보고 창의 순수 로직. 레일 묶음, 안건 종류, 스레드 항목, 미루기 선택지, 항목 지시 머리글.
// 웹판(unified-dashboard pas-report-thread-model.ts)과 같은 뜻으로 맞추되, 앱 타입(api/cardTypes.ts)만 읽는다.
import type { CardComment, CardDetail, CardDto, CardQuestion, CardReport } from '../api/cardTypes';
import { CARD_QUESTION_KEY_PREFIX, type PersistentReportEntry, type PersistentReportMachineClosed } from '../../../packages/wire-schema/src/persistent_report';
import { addProgressMilestones, insertProgress, type AgendaKind, type RailGroups, type ThreadItem } from '../../../packages/soul-ui/src/lib/pas-report-thread-core';

export interface Agenda {
  cardId: string;
  number: number | null;
  title: string;
  kind: AgendaKind;
  /** 이 PAS 판의 장. 카드 목록에서만 온 진행 중 안건은 null이다. */
  entry: PersistentReportEntry | null;
  /** 사용자가 미뤄 둔 시각(ms). 미루지 않았으면 null. 지금보다 뒤인지는 groupAgendas가 가린다. */
  snoozedUntil: number | null;
  agentId: string | null;
  updatedAt: number;
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

function agendaBase(card: CardDto | undefined, entry: PersistentReportEntry | null, cardId: string): Omit<Agenda, 'kind'> {
  return {
    cardId,
    number: card?.number ?? entry?.card_numbers[0] ?? null,
    title: card?.title ?? entry?.title ?? '',
    entry,
    snoozedUntil: parseTime(card?.snoozedUntil),
    agentId: card?.assigneeAgentId ?? null,
    updatedAt: parseTime(entry?.updated_at) ?? parseTime(card?.updatedAt) ?? 0,
  };
}

function kindOfStatus(status: string | undefined): AgendaKind | null {
  if (status === 'review') return 'review';
  if (status === 'blocked') return 'blocked';
  if (status === 'running') return 'running';
  if (status === 'awaiting_verification') return 'verifying';
  return null;
}

/** 판의 한 장을 안건으로 바꾼다. card_id가 없는 PAS 자체 장과 닫힌 질문 장은 안건이 아니다. */
export function entryAgenda(entry: PersistentReportEntry, card: CardDto | undefined): Agenda | null {
  if (!entry.card_id) return null;
  if (entry.key.startsWith(CARD_QUESTION_KEY_PREFIX)) {
    if ((entry.state ?? 'open') !== 'open') return null;
    return { ...agendaBase(card, entry, entry.card_id), kind: entry.question_kind === 'request' ? 'request' : 'question' };
  }
  const kind = kindOfStatus(card?.status ?? entry.card_status);
  return kind ? { ...agendaBase(card, entry, entry.card_id), kind } : null;
}

/** 카드 목록의 진행 중과 검증 대기 카드. 그 밖의 상태는 안건이 아니다. */
export function cardAgenda(card: CardDto): Agenda | null {
  const kind = card.status === 'running' ? 'running' : card.status === 'awaiting_verification' ? 'verifying' : null;
  return kind ? { ...agendaBase(card, null, card.id), kind } : null;
}

export function machineClosedAgenda(closed: PersistentReportMachineClosed, card: CardDto | undefined): Agenda {
  return { ...agendaBase(card, null, closed.card_id), number: closed.card_number, title: closed.title, kind: 'done', updatedAt: parseTime(closed.completed_at) ?? 0 };
}

/**
 * 결재 대기는 판 순서, 미뤄 둠은 되돌아올 시각 순, 진행 중은 최근 갱신 순이다.
 * 진행 중은 결재 대기와 미뤄 둠에 없는 카드만 담는다.
 */
export function groupAgendas(boardAgendas: readonly Agenda[], cards: readonly CardDto[], now: number): RailGroups<Agenda> {
  const seen = new Set<string>();
  const board = boardAgendas.filter(agenda => !seen.has(agenda.cardId) && seen.add(agenda.cardId));
  const snoozed = board.filter(agenda => agenda.snoozedUntil !== null && agenda.snoozedUntil > now)
    .sort((a, b) => a.snoozedUntil! - b.snoozedUntil!);
  const snoozedIds = new Set(snoozed.map(agenda => agenda.cardId));
  const pending = board.filter(agenda => !snoozedIds.has(agenda.cardId));
  const running = cards.flatMap(card => seen.has(card.id) ? [] : cardAgenda(card) ?? [])
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return { pending, running, snoozed, holdCount: cards.filter(card => card.status === 'on_hold').length };
}

const clock = (date: Date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** 미뤄 둔 행에 쓰는 되돌아올 시각. 오늘이면 시각만, 내일이면 「내일」, 그 뒤는 월/일. */
export function formatReturnTime(at: number, now: number): string {
  const target = new Date(at), today = new Date(now);
  const dayOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((dayOf(target) - dayOf(today)) / 86_400_000);
  if (diffDays <= 0) return clock(target);
  if (diffDays === 1) return translate('persistent:thread.tomorrowAt', { time: clock(target) });
  return `${target.getMonth() + 1}/${target.getDate()} ${clock(target)}`;
}

const ORDER: Record<ThreadItem<unknown, unknown>['kind'], number> = { request: 0, milestone: 1, question: 2, report: 3, comments: 4, progress: 5 };

/**
 * 카드 상세를 한 줄기 시간순 스레드로 합친다.
 * 이정표는 상황판 문구, 상태 전환, 담당이 아닌 세션의 위임이다. statusHistory가 아직 없는 응답은 그 이정표만 뺀다.
 * 질문 글타래의 커멘트는 질문 블록이 그리므로 따로 두지 않는다.
 */
export function buildThread(detail: CardDetail): ThreadItem<CardComment, CardQuestion, CardReport>[] {
  const card = detail.card;
  const flat: ThreadItem<CardComment, CardQuestion, CardReport>[] = [];
  if (card.request.trim() || card.attachments?.length) flat.push({ id: 'request', at: parseTime(card.createdAt) ?? 0, kind: 'request' });
  const nowEntries = detail.nowHistory?.length ? detail.nowHistory
    : card.now ? [{ id: 'now-current', text: card.now.text, ask: card.now.ask, at: card.now.updatedAt }] : [];
  const seenNow = new Set<string>();
  nowEntries.forEach(entry => {
    const key = entry.id;
    const text = entry.text.trim() || entry.ask || '';
    if (!text.trim() || seenNow.has(key)) return;
    seenNow.add(key);
    flat.push({ id: entry.id, at: parseTime(entry.at) ?? 0, kind: 'milestone', tone: 'now', text });
  });
  (detail.statusHistory ?? []).forEach((entry, index) => {
    flat.push({ id: `status:${entry.at}:${index}`, at: parseTime(entry.at) ?? 0, kind: 'milestone', tone: 'status',
      text: translate('persistent:thread.statusChanged', { status: translate(`cards:status.${entry.status}`, { defaultValue: entry.status }) }) });
  });
  for (const session of detail.sessions) {
    if (session.agentSessionId === card.assigneeSessionId) continue;
    flat.push({ id: `session:${session.agentSessionId}`, at: parseTime(session.createdAt) ?? 0, kind: 'milestone', tone: 'delegate',
      text: translate('persistent:thread.delegated', { agent: session.agentName ?? session.agentId ?? session.agentSessionId }) });
  }
  const questionIds = new Set(detail.questions.map(question => question.id));
  for (const question of detail.questions) {
    flat.push({ id: `question:${question.id}`, at: parseTime(question.askedAt) ?? 0, kind: 'question', question });
  }
  for (const report of detail.reports) flat.push({ id: `report:${report.id}`, at: parseTime(report.createdAt) ?? 0, kind: 'report', report });
  addProgressMilestones(flat, detail.progress, milestone => milestone.text?.trim() || milestone.ask || '');
  const all = new Map<string, CardComment>();
  for (const comment of detail.comments ?? []) if (comment.kind !== 'note') all.set(comment.id, comment);
  const lines = [...all.values()].filter(comment => !(comment.questionId && questionIds.has(comment.questionId)));
  type Entry = { at: number; order: number; id: string; item?: ThreadItem<CardComment, CardQuestion, CardReport>; comment?: CardComment };
  const entries: Entry[] = [
    ...flat.map(item => ({ at: item.at, order: ORDER[item.kind], id: item.id, item })),
    ...lines.map(comment => ({ at: parseTime(comment.createdAt) ?? 0, order: ORDER.comments, id: comment.id, comment })),
  ].sort((a, b) => a.at - b.at || a.order - b.order || a.id.localeCompare(b.id));
  const thread: ThreadItem<CardComment, CardQuestion, CardReport>[] = [];
  for (const { item, comment } of entries) {
    if (item) { thread.push(item); continue; }
    const last = thread[thread.length - 1];
    if (last?.kind === 'comments') last.comments.push(comment!);
    else thread.push({ id: `comments:${comment!.id}`, at: parseTime(comment!.createdAt) ?? 0, kind: 'comments', comments: [comment!] });
  }
  return insertProgress(thread, detail.progress);
}

export const isOpenCardQuestion = (question: CardQuestion) => question.answer === null && !question.withdrawnAt;

/** 열린 질문(여럿이면 판의 질문 장에 맞는 것, 없으면 가장 앞). */
export function openQuestionOf(detail: CardDetail | undefined, entry: PersistentReportEntry | null): CardQuestion | null {
  const open = (detail?.questions ?? []).filter(isOpenCardQuestion);
  return (entry?.question_id ? open.find(question => question.id === entry.question_id) : undefined) ?? open[0] ?? null;
}
