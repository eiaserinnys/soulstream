import { clockOptions } from "@soulstream/i18n";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CARD_QUESTION_KEY_PREFIX, type PersistentReportEntry, type PersistentReportMachineClosed } from "../../../../packages/wire-schema/src/persistent_report";
import { isOpenCardQuestion } from "../CardQuestionBlock";
import type { AgendaKind, RailGroups } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { parseTime, type Translate } from "../card-thread-model";

export type ReportEntry = PersistentReportEntry & { card_id?: string; card_status?: string };

export interface Agenda {
  cardId: string;
  number: number | null;
  title: string;
  kind: AgendaKind;
  /** 이 PAS 판의 장. 카드 목록에서만 온 진행 중 안건은 null이다. */
  entry: ReportEntry | null;
  /** 사용자가 미뤄 둔 시각(ms). 미루지 않았으면 null. 지금보다 뒤인지는 groupAgendas가 가린다. */
  snoozedUntil: number | null;
  agentId: string | null;
  portraitUrl: string | null;
  updatedAt: number;
}

function agendaBase(card: CardRow | undefined, entry: ReportEntry | null, cardId: string): Omit<Agenda, "kind"> {
  return {
    cardId,
    number: card?.number ?? entry?.card_numbers[0] ?? null,
    title: card?.title ?? entry?.title ?? "",
    entry,
    snoozedUntil: parseTime(card?.snoozedUntil),
    agentId: card?.assigneeAgent?.agentId ?? card?.assigneeAgentId ?? null,
    portraitUrl: card?.assigneeAgent?.portraitUrl ?? null,
    updatedAt: parseTime(entry?.updated_at) ?? parseTime(card?.updatedAt) ?? 0,
  };
}

function kindOfStatus(status: string | undefined): AgendaKind | null {
  if (status === "review") return "review";
  if (status === "blocked") return "blocked";
  if (status === "running") return "running";
  if (status === "awaiting_verification") return "verifying";
  return null;
}

/** 판의 한 장을 안건으로 바꾼다. card_id가 없는 PAS 자체 장과 닫힌 질문 장은 안건이 아니다. */
export function entryAgenda(entry: ReportEntry, card: CardRow | undefined): Agenda | null {
  if (!entry.card_id) return null;
  if (entry.key.startsWith(CARD_QUESTION_KEY_PREFIX)) {
    if ((entry.state ?? "open") !== "open") return null;
    return { ...agendaBase(card, entry, entry.card_id), kind: entry.question_kind === "request" ? "request" : "question" };
  }
  const kind = kindOfStatus(card?.status ?? entry.card_status);
  return kind ? { ...agendaBase(card, entry, entry.card_id), kind } : null;
}

/** 카드 목록의 진행 중과 검증 대기 카드. 그 밖의 상태는 안건이 아니다. */
export function cardAgenda(card: CardRow): Agenda | null {
  const kind = card.status === "running" ? "running" : card.status === "awaiting_verification" ? "verifying" : null;
  return kind ? { ...agendaBase(card, null, card.id), kind } : null;
}

export function machineClosedAgenda(closed: PersistentReportMachineClosed, card: CardRow | undefined): Agenda {
  return { ...agendaBase(card, null, closed.card_id), number: closed.card_number, title: closed.title, kind: "done", updatedAt: parseTime(closed.completed_at) ?? 0 };
}

/**
 * 결재 대기는 판 순서, 미뤄 둠은 되돌아올 시각 순, 진행 중은 최근 갱신 순이다.
 * 진행 중은 결재 대기와 미뤄 둠에 없는 카드만 담는다.
 */
export function groupAgendas(boardAgendas: readonly Agenda[], cards: readonly CardRow[], now: number): RailGroups<Agenda> {
  const seen = new Set<string>();
  const board = boardAgendas.filter(agenda => !seen.has(agenda.cardId) && seen.add(agenda.cardId));
  const snoozed = board.filter(agenda => agenda.snoozedUntil !== null && agenda.snoozedUntil > now)
    .sort((a, b) => a.snoozedUntil! - b.snoozedUntil!);
  const snoozedIds = new Set(snoozed.map(agenda => agenda.cardId));
  const pending = board.filter(agenda => !snoozedIds.has(agenda.cardId));
  const running = cards.flatMap(card => seen.has(card.id) ? [] : cardAgenda(card) ?? [])
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return { pending, running, snoozed, holdCount: cards.filter(card => card.status === "on_hold").length };
}

export function formatThreadTime(at: number, withDate: boolean, locale: string): string {
  const options: Intl.DateTimeFormatOptions = clockOptions();
  if (withDate) Object.assign(options, { month: "numeric", day: "numeric" });
  return new Date(at).toLocaleString(locale, options);
}

export function formatReturnTime(at: number, now: number, t: Translate, locale: string): string {
  const target = new Date(at), today = new Date(now);
  const dayOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((dayOf(target) - dayOf(today)) / 86_400_000);
  const time = formatThreadTime(at, diffDays > 1, locale);
  return diffDays === 1 ? t("persistent.thread.tomorrowAt", { time }) : time;
}

/** 열린 질문(여럿이면 판의 질문 장에 맞는 것, 없으면 가장 앞). */
export function openQuestionOf(detail: CardDetail | undefined, entry: ReportEntry | null): CardQuestion | null {
  const open = (detail?.questions ?? []).filter(isOpenCardQuestion);
  return (entry?.question_id ? open.find(question => question.id === entry.question_id) : undefined) ?? open[0] ?? null;
}
