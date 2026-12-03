import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import type { useTranslation } from "react-i18next";
import type { CardComment, CardDetail, CardNowHistoryEntry, CardQuestion, CardReport } from "@seosoyoung/soul-ui/cards/card-types";
import { addProgressMilestones, insertProgress, type ThreadItem } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";

export type Translate = ReturnType<typeof useTranslation>["t"];

export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

const ORDER: Record<ThreadItem<unknown, unknown>["kind"], number> = { request: 0, milestone: 1, question: 2, report: 3, comments: 4, progress: 5 };

/**
 * 카드 상세를 한 줄기 시간순 스레드로 합친다.
 * 이정표는 상황판 문구, 상태 전환, 담당이 아닌 세션의 위임이다. statusHistory가 아직 없는 응답은 그 이정표만 뺀다.
 * 질문 글타래의 커멘트는 질문 블록이 그리므로 따로 두지 않는다.
 */
export function buildThread(detail: CardDetail, t: Translate): ThreadItem<CardComment, CardQuestion, CardReport>[] {
  const card = detail.card;
  const flat: ThreadItem<CardComment, CardQuestion, CardReport>[] = [];
  if (card.request.trim() || card.attachments?.length) flat.push({ id: "request", at: parseTime(card.createdAt) ?? 0, kind: "request" });
  const nowEntries = detail.nowHistory?.length ? detail.nowHistory
    : card.now ? [{ ...card.now, id: "now-current", at: card.now.updatedAt }] : [];
  const seenNow = new Set<string>();
  nowEntries.forEach(entry => {
    const text = cardNowText(entry, t).trim() || entry.ask || "";
    const key = entry.id;
    if (!text.trim() || seenNow.has(key)) return;
    seenNow.add(key);
    flat.push({ id: entry.id, at: parseTime(entry.at) ?? 0, kind: "milestone", tone: "now", text });
  });
  (detail.statusHistory ?? []).forEach((entry, index) => {
    flat.push({ id: `status:${entry.at}:${index}`, at: parseTime(entry.at) ?? 0, kind: "milestone", tone: "status",
      text: t("persistent.thread.statusChanged", { status: t(`persistent.thread.status.${entry.status}`, { defaultValue: entry.status }) }) });
  });
  for (const session of [...detail.sessions, ...(detail.descendantSessions ?? [])]) {
    if (session.sessionId === card.assigneeSessionId) continue;
    flat.push({ id: `session:${session.sessionId}`, at: parseTime(session.createdAt) ?? 0, kind: "milestone", tone: "delegate",
      text: t("persistent.thread.delegated", { agent: session.agentName ?? session.agentId }) });
  }
  const questionIds = new Set(detail.questions.map(question => question.id));
  for (const question of detail.questions) flat.push({ id: `question:${question.id}`, at: parseTime(question.askedAt) ?? 0, kind: "question", question });
  for (const report of detail.reports) flat.push({ id: `report:${report.id}`, at: parseTime(report.createdAt) ?? 0, kind: "report", report });
  addProgressMilestones(flat, detail.progress, milestone => cardNowText({ ...milestone, text: milestone.text ?? "" } as CardNowHistoryEntry, t).trim() || milestone.ask || "");
  const all = new Map<string, CardComment>();
  for (const comment of detail.comments ?? []) if (comment.kind !== "note") all.set(comment.id, comment);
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
    if (last?.kind === "comments") last.comments.push(comment!);
    else thread.push({ id: `comments:${comment!.id}`, at: parseTime(comment!.createdAt) ?? 0, kind: "comments", comments: [comment!] });
  }
  return insertProgress(thread, detail.progress);
}
