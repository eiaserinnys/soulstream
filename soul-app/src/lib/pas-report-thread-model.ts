import { cardNowText } from '../i18n/cardNowText';
import { translate } from '../i18n/appI18n';
import type { CardComment, CardDetail, CardNow, CardQuestion, CardReport } from '../api/cardTypes';
import { addProgressMilestones, insertProgress, type ThreadItem } from '../../../packages/soul-ui/src/lib/pas-report-thread-core';

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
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
    : card.now ? [{ ...card.now, id: 'now-current', at: card.now.updatedAt }] : [];
  const seenNow = new Set<string>();
  nowEntries.forEach(entry => {
    const key = entry.id;
    const text = cardNowText(entry).trim() || entry.ask || '';
    if (!text.trim() || seenNow.has(key)) return;
    seenNow.add(key);
    flat.push({ id: entry.id, at: parseTime(entry.at) ?? 0, kind: 'milestone', tone: 'now', text });
  });
  (detail.statusHistory ?? []).forEach((entry, index) => {
    flat.push({ id: `status:${entry.at}:${index}`, at: parseTime(entry.at) ?? 0, kind: 'milestone', tone: 'status',
      text: translate('persistent:thread.statusChanged', { status: translate(`cards:status.${entry.status}`, { defaultValue: entry.status }) }) });
  });
  for (const session of [...detail.sessions, ...(detail.descendantSessions ?? [])]) {
    if (session.agentSessionId === card.assigneeSessionId) continue;
    flat.push({ id: `session:${session.agentSessionId}`, at: parseTime(session.createdAt) ?? 0, kind: 'milestone', tone: 'delegate',
      text: translate('persistent:thread.delegated', { agent: session.agentName ?? session.agentId ?? session.agentSessionId }) });
  }
  const questionIds = new Set(detail.questions.map(question => question.id));
  for (const question of detail.questions) {
    flat.push({ id: `question:${question.id}`, at: parseTime(question.askedAt) ?? 0, kind: 'question', question });
  }
  for (const report of detail.reports) flat.push({ id: `report:${report.id}`, at: parseTime(report.createdAt) ?? 0, kind: 'report', report });
  addProgressMilestones(flat, detail.progress, milestone => cardNowText({ ...milestone, text: milestone.text ?? '', system: milestone.system as CardNow['system'] }).trim() || milestone.ask || '');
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
