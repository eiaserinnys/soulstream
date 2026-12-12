/** @vitest-environment jsdom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CardComment, CardDetail, CardLinkedSession, CardNowHistoryEntry, CardQuestion, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardTimeline } from "../../CardTimeline";
import { createDomView, enableReactAct } from "../../../tests/dom_test_helpers";

const card = (patch: Partial<CardRow> = {}): CardRow => ({
  id: "c", number: 1, folderId: "f", title: "제목", request: "", brief: "", attachments: [], status: "running",
  blockedKind: null, blockedDetail: null, positionKey: "a", queuePositionKey: null,
  assigneeKind: "session", assigneeAgentId: "agent", assigneeUserId: null, assigneeSessionId: "owner",
  nodeId: "node", modelPreset: null, version: 1, archived: false,
  createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", ...patch,
}) as CardRow;
const comment = (id: string, body: string, createdAt: string, authorKind: "user" | "agent" = "user"): CardComment => ({
  id, cardId: "c", authorKind, authorId: authorKind, sessionId: null, kind: "comment", body, createdAt,
});
const report = (id: string, createdAt: string): CardReport => ({
  id, title: `보고 ${id}`, format: "markdown", body: "결론\n\n![캡처](https://example.test/a.png)", createdAt, sessionId: null,
});
const question = (id: string, patch: Partial<CardQuestion> = {}): CardQuestion => ({
  id, text: `질문 ${id}`, options: null, answer: null, askedAt: "2026-10-01T00:06:00Z", answeredAt: null, ...patch,
});
const now = (id: string, at: string): CardNowHistoryEntry => ({ id, text: id, turn: "agent", ask: null, at });
const session = (sessionId: string, callerSessionId: string | null, patch: Partial<CardLinkedSession> = {}): CardLinkedSession => ({
  sessionId, cardId: "c", displayName: null, nodeId: "node", agentId: `agent-${sessionId}`, status: "completed",
  createdAt: "2026-10-01T00:05:00Z", callerSessionId, updatedAt: "2026-10-01T00:05:00Z", ...patch,
});
const detail = (patch: Partial<CardDetail> = {}): CardDetail => ({
  card: card({ request: "요청" }), reports: [], questions: [], sessions: [], comments: [], ...patch,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  enableReactAct();
  ({ container: host, root } = createDomView());
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const draw = async (value: CardDetail, extra: Partial<Parameters<typeof CardTimeline>[0]> = {}) => {
  await act(() => root.render(<CardTimeline card={value.card} detail={value} portraitUrl={null} pending={false} {...extra} />));
};

it("groups the stream into director chapters, merges neighboring comments and opens only the last and open-question chapters", async () => {
  const value = detail({
    card: card({ request: "원래 요청 첫 줄\n요청 둘째 줄" }),
    reports: [report("r1", "2026-10-01T00:04:00Z"), report("r2", "2026-10-02T00:04:00Z")],
    questions: [
      question("q1", { answer: "답변 본문", answeredAt: "2026-10-01T00:07:00Z" }),
      question("q2", { askedAt: "2026-10-01T00:10:00Z" }),
    ],
    sessions: [
      session("owner", null, { status: "running" }),
      session("err", "owner", { status: "error", agentName: "오류 수행자" }),
    ],
    comments: [
      comment("c1", "첫 커멘트 첫 줄\n첫 커멘트 둘째 줄", "2026-10-01T00:01:00Z"),
      comment("c2", "둘째 커멘트", "2026-10-01T00:02:00Z"),
      comment("a1", "에이전트 답", "2026-10-01T00:03:00Z", "agent"),
      comment("c3", "마지막 지시", "2026-10-01T00:09:00Z"),
    ],
  });
  await draw(value);

  const chapters = [...host.querySelectorAll<HTMLElement>("[data-chapter]")];
  expect(chapters.map(chapter => chapter.dataset.chapterKind)).toEqual(["request", "comment", "answer", "comment"]);
  expect(chapters.map(chapter => chapter.dataset.open)).toEqual(["false", "false", "false", "true"]);

  const requestHead = chapters[0]!.querySelector<HTMLElement>("[data-chapter-head]")!;
  expect(requestHead.textContent).toContain("원래 요청 첫 줄");
  expect(requestHead.textContent).not.toContain("요청 둘째 줄");
  expect(chapters[0]!.querySelector("[data-chapter-body]")).toBeNull();

  const mergedHead = chapters[1]!.querySelector<HTMLElement>("[data-chapter-head]")!;
  expect(mergedHead.textContent).toContain("첫 커멘트 첫 줄");
  expect(mergedHead.textContent).toContain("외 1");
  expect(mergedHead.textContent).toContain("증거 1");
  expect(mergedHead.textContent).toContain("오류 1");

  expect(mergedHead.textContent).toContain("결정 1");
  const answerHead = chapters[2]!.querySelector<HTMLElement>("[data-chapter-head]")!;
  expect(answerHead.textContent).toContain("답변 본문");
  expect(answerHead.textContent).not.toContain("결정");

  const lastBody = chapters[3]!.querySelector<HTMLElement>("[data-chapter-body]")!;
  expect(lastBody.textContent).toContain("마지막 지시");
  expect(lastBody.textContent).toContain("질문 q2");
  const days = [...lastBody.querySelectorAll<HTMLElement>("[data-chapter-day]")];
  expect(days).toHaveLength(1);
  const laterReport = [...lastBody.querySelectorAll<HTMLElement>("[data-card-entry]")].find(entry => entry.textContent?.includes("보고 r2"))!;
  expect(days[0]!.compareDocumentPosition(laterReport) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await act(() => mergedHead.click());
  const body = chapters[1]!.querySelector<HTMLElement>("[data-chapter-body]")!;
  expect([...body.querySelectorAll("[data-card-entry]")].map(entry => entry.getAttribute("data-card-entry")))
    .toEqual(["커멘트", "커멘트", "커멘트", "보고", "질문"]);
  expect(body.textContent).toContain("둘째 커멘트");
  expect(body.textContent).toContain("에이전트 답");
  expect(body.textContent).toContain("보고 r1");
});

it("opens a collapsed chapter from its head and collapses it again from the pinned head", async () => {
  const value = detail({ card: card({ request: "요청 본문" }), comments: [comment("c1", "다음 지시", "2026-10-01T00:05:00Z")] });
  await draw(value);

  const request = host.querySelector<HTMLElement>('[data-chapter-kind="request"]')!;
  expect(request.dataset.open).toBe("false");
  expect(request.querySelector("[data-chapter-body]")).toBeNull();

  await act(() => request.querySelector<HTMLButtonElement>("[data-chapter-head]")!.click());
  expect(request.dataset.open).toBe("true");
  expect(request.querySelector("[data-chapter-body]")!.textContent).toContain("요청 본문");
  expect(request.querySelector("[data-chapter-open-head]")!.hasAttribute("data-sticky")).toBe(true);

  await act(() => request.querySelector<HTMLButtonElement>("[data-chapter-recollapse]")!.click());
  expect(request.dataset.open).toBe("false");
  expect(request.querySelector("[data-chapter-body]")).toBeNull();
  expect(request.querySelector("[data-chapter-head]")!.textContent).toContain("요청 본문");
});

it("shows an errored child session as a worker-error row that opens the session", async () => {
  const value = detail({
    sessions: [
      session("owner", null, { status: "running" }),
      session("err", "owner", { status: "error", agentName: "오류 수행자" }),
    ],
  });
  const open = vi.fn();
  await draw(value, { onOpenSessionById: open });

  const row = host.querySelector<HTMLElement>('[data-error-session="err"]')!;
  expect(row).not.toBeNull();
  expect(row.textContent).toContain("수행자 오류");
  expect(row.textContent).toContain("오류 수행자");
  expect(host.querySelector('[data-session-line="err"]')).toBeNull();
  const openButton = [...row.querySelectorAll("button")].find(button => button.textContent === "세션 열기")!;
  await act(() => openButton.click());
  expect(open).toHaveBeenCalledWith("err");
});

it("shows a load failure at the seam and retries without dropping the records already shown", async () => {
  const onLoad = vi.fn();
  const value = detail({ nowHistory: [now("n3", "2026-10-01T03:00:00Z"), now("n4", "2026-10-01T04:00:00Z")] });
  await draw(value, { olderHistory: { total: 3, cursor: "c1", status: "error", onLoad } });

  const seam = host.querySelector<HTMLElement>("[data-stream-seam]")!;
  expect(seam.textContent).toContain("이전 기록 1건");
  expect(seam.textContent).toContain("이전 기록을 받지 못했습니다");
  expect(host.textContent).toContain("n3");
  await act(() => [...seam.querySelectorAll("button")].find(button => button.textContent === "다시 시도")!.click());
  expect(onLoad).toHaveBeenCalledTimes(1);
});

it("shows a new-report chip when a report arrives while scrolled away and clears it on press", async () => {
  const value = detail({ nowHistory: [now("n1", "2026-10-01T01:00:00Z")] });
  const page = (reports: CardReport[]) => <div data-chronicle-scroll><CardTimeline card={value.card} detail={{ ...value, reports }} portraitUrl={null} pending={false} /></div>;
  await act(() => root.render(page([])));
  const scroll = host.querySelector<HTMLElement>("[data-chronicle-scroll]")!;
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, get: () => 1000 });
  Object.defineProperty(scroll, "clientHeight", { configurable: true, get: () => 300 });
  scroll.scrollTop = 100;
  await act(() => scroll.dispatchEvent(new Event("scroll")));

  await act(() => root.render(page([report("r1", "2026-10-01T05:00:00Z")])));
  const chip = host.querySelector<HTMLButtonElement>("[data-stream-new-reports]")!;
  expect(chip.textContent).toBe("새 보고 1");
  await act(() => chip.click());
  expect(scroll.scrollTop).toBe(1000);
  expect(host.querySelector("[data-stream-new-reports]")).toBeNull();
});

it("opens the chapter that holds an unanswered question even when it is not the last chapter", async () => {
  const value = detail({
    card: card({ request: "원래 요청" }),
    comments: [
      comment("c1", "첫 날 지시", "2026-10-01T01:00:00Z"),
      comment("c2", "둘째 날 지시", "2026-10-02T01:00:00Z"),
    ],
    questions: [question("q1", { askedAt: "2026-10-01T02:00:00Z" })],
  });
  await draw(value, { detailQuestions: true });

  const chapters = [...host.querySelectorAll<HTMLElement>("[data-chapter]")];
  expect(chapters.map(chapter => chapter.dataset.chapterKind)).toEqual(["request", "comment", "comment"]);
  expect(chapters.map(chapter => chapter.dataset.open)).toEqual(["false", "true", "true"]);
  expect(chapters[1]!.textContent).toContain("질문 q1");
});

it("opens a late answer at the time it was answered and counts the decision in the question chapter", async () => {
  const value = detail({
    card: card({ request: "원래 요청" }),
    comments: [
      comment("c1", "첫 지시", "2026-10-01T00:01:00Z"),
      comment("c2", "사이 지시", "2026-10-01T00:03:00Z"),
      comment("c3", "마지막 지시", "2026-10-01T00:05:00Z"),
      comment("a1", "사이 답", "2026-10-01T00:02:30Z", "agent"),
    ],
    questions: [question("q1", { text: "질문 본문", askedAt: "2026-10-01T00:02:00Z", answer: "답변 본문", answeredAt: "2026-10-01T00:04:00Z" })],
  });
  await draw(value, { detailQuestions: true });

  const chapters = [...host.querySelectorAll<HTMLElement>("[data-chapter]")];
  expect(chapters.map(chapter => chapter.dataset.chapterKind)).toEqual(["request", "comment", "comment", "answer", "comment"]);
  expect(chapters[1]!.querySelector("[data-chapter-head]")!.textContent).toContain("결정 1");
  const answerHead = chapters[3]!.querySelector("[data-chapter-head]")!;
  expect(answerHead.textContent).toContain("답변 본문");
  expect(answerHead.textContent).not.toContain("결정");

  for (const chapter of chapters) {
    const head = chapter.querySelector<HTMLButtonElement>("[data-chapter-head]");
    if (head) await act(() => head.click());
  }
  expect(chapters[1]!.textContent).toContain("질문 본문");
  expect(chapters[1]!.textContent).toContain("사이 답");
  expect(chapters[2]!.textContent).toContain("사이 지시");
  expect(chapters[2]!.textContent).not.toContain("답변 본문");
  expect(chapters[3]!.textContent).toContain("답변 본문");
});

it("shows the date on chapter heads and keeps day dividers inside the chapter that spans days", async () => {
  const value = detail({
    card: card({ request: "원래 요청" }),
    comments: [
      comment("c1", "첫 날 지시", "2026-10-01T01:00:00Z"),
      comment("c2", "둘째 날 지시", "2026-10-02T10:00:00Z"),
    ],
    questions: [question("q1", { askedAt: "2026-10-01T02:00:00Z" })],
    reports: [report("r1", "2026-10-02T09:00:00Z"), report("r2", "2026-10-03T09:00:00Z")],
  });
  await draw(value, { detailQuestions: true });

  expect(host.textContent).not.toContain("9999");
  const chapters = [...host.querySelectorAll<HTMLElement>("[data-chapter]")];
  const stamps = chapters.map(chapter => chapter.querySelector<HTMLElement>("[data-chapter-head], [data-chapter-open-head]")!.querySelector<HTMLElement>("time")!.textContent!);
  for (const stamp of stamps) expect(stamp).toMatch(/^\d{1,2}\.\d{2} \d{2}:\d{2}$/);
  expect(new Set(stamps).size).toBeGreaterThan(1);

  for (const chapter of chapters) {
    const body = chapter.querySelector<HTMLElement>("[data-chapter-body]");
    if (!body) continue;
    const firstEntry = body.querySelector<HTMLElement>("[data-card-entry]");
    const firstDay = body.querySelector<HTMLElement>("[data-chapter-day]");
    if (firstEntry && firstDay) expect(firstEntry.compareDocumentPosition(firstDay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  const lastBody = chapters.at(-1)!.querySelector<HTMLElement>("[data-chapter-body]")!;
  expect(lastBody.querySelectorAll("[data-chapter-day]")).toHaveLength(1);
});
