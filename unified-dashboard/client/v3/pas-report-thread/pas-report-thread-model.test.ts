import { createI18n } from "@soulstream/i18n";
import { describe, expect, it } from "vitest";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import {
  cardAgenda, entryAgenda, formatReturnTime, groupAgendas, openQuestionOf, type ReportEntry,
} from "./pas-report-thread-model";

const card = (patch: Partial<CardRow> & { id: string }): CardRow => ({
  number: 1, folderId: "f", title: "제목", request: "요청", brief: "", attachments: [], status: "review", blockedKind: null, blockedDetail: null,
  positionKey: "a", queuePositionKey: null, assigneeKind: "agent", assigneeAgentId: "roselin", assigneeUserId: null, assigneeSessionId: "s-main",
  nodeId: null, modelPreset: null, version: 1, archived: false, createdAt: "2026-11-25T01:00:00.000Z", updatedAt: "2026-11-25T02:00:00.000Z", ...patch,
}) as CardRow;
const entry = (patch: Partial<ReportEntry> & { key: string }): ReportEntry => ({
  kind: "see", title: "장 제목", card_numbers: [7], context: "", action: "", options: [], state: "open", answer: "", updated_at: "2026-11-25T02:00:00.000Z",
  card_id: "c1", card_status: "review", ...patch,
}) as ReportEntry;

describe("entryAgenda", () => {
  it("판의 장을 데이터로 종류를 가른다", () => {
    expect(entryAgenda(entry({ key: "cq_a", question_kind: "choice" }), undefined)?.kind).toBe("question");
    expect(entryAgenda(entry({ key: "cq_a", question_kind: "request" }), undefined)?.kind).toBe("request");
    expect(entryAgenda(entry({ key: "card_c1" }), card({ id: "c1", status: "review" }))?.kind).toBe("review");
    expect(entryAgenda(entry({ key: "card_c1", card_status: "blocked" }), undefined)?.kind).toBe("blocked");
    expect(entryAgenda(entry({ key: "card_c1" }), card({ id: "c1", status: "awaiting_verification" }))?.kind).toBe("verifying");
  });
  it("card_id가 없는 PAS 자체 장과 답한 질문 장, 끝난 카드는 안건이 아니다", () => {
    expect(entryAgenda(entry({ key: "x", card_id: undefined }), undefined)).toBeNull();
    expect(entryAgenda(entry({ key: "cq_a", state: "answered" }), undefined)).toBeNull();
    expect(entryAgenda(entry({ key: "card_c1" }), card({ id: "c1", status: "done" }))).toBeNull();
  });
  it("카드의 snoozedUntil을 읽고, 없는 응답에서도 깨지지 않는다", () => {
    expect(entryAgenda(entry({ key: "card_c1" }), card({ id: "c1", snoozedUntil: "2026-11-26T00:00:00.000Z" }))?.snoozedUntil).toBe(Date.parse("2026-11-26T00:00:00.000Z"));
    expect(entryAgenda(entry({ key: "card_c1" }), card({ id: "c1" }))?.snoozedUntil).toBeNull();
    expect(entryAgenda(entry({ key: "card_c1" }), card({ id: "c1", snoozedUntil: "아님" }))?.snoozedUntil).toBeNull();
  });
});

describe("groupAgendas", () => {
  const now = Date.parse("2026-11-25T12:00:00.000Z");
  const board = [
    entryAgenda(entry({ key: "card_a", card_id: "a" }), card({ id: "a", number: 1 }))!,
    entryAgenda(entry({ key: "card_b", card_id: "b" }), card({ id: "b", number: 2, snoozedUntil: "2026-11-25T15:00:00.000Z" }))!,
    entryAgenda(entry({ key: "card_c", card_id: "c" }), card({ id: "c", number: 3, snoozedUntil: "2026-11-25T11:00:00.000Z" }))!,
  ];
  const cards = [
    card({ id: "a", status: "review" }), card({ id: "r1", status: "running", updatedAt: "2026-11-25T03:00:00.000Z" }),
    card({ id: "r2", status: "awaiting_verification", updatedAt: "2026-11-25T05:00:00.000Z" }), card({ id: "r3", status: "queued" }),
    card({ id: "h1", status: "on_hold" }), card({ id: "h2", status: "on_hold" }),
  ];
  const groups = groupAgendas(board, cards, now);
  it("미룬 것만 미뤄 둠으로 가고, 지난 시각은 결재 대기로 돌아온다", () => {
    expect(groups.snoozed.map(agenda => agenda.cardId)).toEqual(["b"]);
    expect(groups.pending.map(agenda => agenda.cardId)).toEqual(["a", "c"]);
  });
  it("진행 중은 running과 검증 대기 가운데 결재 대기에 없는 것을 최근 갱신 순으로 둔다", () => {
    expect(groups.running.map(agenda => [agenda.cardId, agenda.kind])).toEqual([["r2", "verifying"], ["r1", "running"]]);
  });
  it("보류함 개수는 on_hold 카드 수다", () => {
    expect(groups.holdCount).toBe(2);
  });
  it("진행 중이 아닌 카드는 안건이 되지 않는다", () => {
    expect(cardAgenda(card({ id: "q", status: "queued" }))).toBeNull();
  });
});

const { t } = createI18n("ko");

describe("formatReturnTime", () => {
  const now = new Date(2026, 10, 25, 10, 0).getTime();
  it("오늘은 시각, 내일은 「내일」, 그 뒤는 월/일을 붙인다", () => {
    expect(formatReturnTime(new Date(2026, 10, 25, 19, 0).getTime(), now, t, "ko")).toBe("19:00");
    expect(formatReturnTime(new Date(2026, 10, 26, 9, 5).getTime(), now, t, "ko")).toBe("내일 09:05");
    expect(formatReturnTime(new Date(2026, 10, 28, 9, 0).getTime(), now, t, "ko")).toBe(new Intl.DateTimeFormat("ko", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(2026, 10, 28, 9, 0)));
  });
});

describe("질문과 항목 지시", () => {
  it("열린 질문을 찾고, 답한 질문은 열린 것으로 치지 않는다", () => {
    const open: CardQuestion = { id: "q1", text: "?", options: null, answer: null, askedAt: "t", answeredAt: null };
    const answered: CardQuestion = { ...open, id: "q0", answer: "응", answeredAt: "t" };
    const detail = { card: card({ id: "c1" }), reports: [], questions: [answered, open], sessions: [] } as CardDetail;
    expect(openQuestionOf(detail, null)?.id).toBe("q1");
    expect(openQuestionOf(undefined, null)).toBeNull();
  });
});
