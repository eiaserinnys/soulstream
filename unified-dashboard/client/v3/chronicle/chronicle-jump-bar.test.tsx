/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardCheckItem, CardDetail, CardItemEvidence, CardLinkedSession, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardDetailPane } from "../CardDetailPane";
import { createDomView, enableReactAct, settle } from "../../tests/dom_test_helpers";

vi.mock("@seosoyoung/soul-ui/cards/card-api", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui/cards/card-api")>(), cardRequest: vi.fn(),
}));
vi.mock("../useCardSessionPages", async original => ({
  ...await original<typeof import("../useCardSessionPages")>(), useCardSessionPages: () => ({ sessions: [], loading: false }),
}));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList", () => ({
  CardSessionVirtualList: ({ data, itemContent }: { data: unknown[]; itemContent: (index: number, row: unknown) => React.ReactNode }) =>
    <div>{data.map((row, index) => <div key={index}>{itemContent(index, row)}</div>)}</div>,
}));
vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: null }), useSessionListProvider: () => ({ sessions: [], loading: false }),
}));

const image = (name: string): CardItemEvidence => ({ type: "image", url: `https://example.test/${name}.png`, label: name });
const item = (patch: Partial<CardCheckItem>): CardCheckItem => ({
  id: 1, title: "첫 항목", state: "done", result: "첫 결과", evidence: [], caveat: null, rev: 1, confirmed: null,
  fixOpen: 0, reopened: null, from: null, createdAt: "2026-10-01T00:00:00Z", reportedAt: null, display: "reported", revisions: [], ...patch,
});
const linked = (sessionId: string, callerSessionId: string | null, status = "completed"): CardLinkedSession => ({
  sessionId, cardId: "jump", displayName: null, nodeId: "node", agentId: `agent-${sessionId}`,
  status: status as CardLinkedSession["status"], createdAt: "2026-10-01T00:00:00Z", callerSessionId, updatedAt: "2026-10-01T00:00:00Z",
});
const openQuestion: CardQuestion = { id: "q-open", text: "확인할까요?", options: null, answer: null, askedAt: "2026-10-01T00:20:00Z", answeredAt: null };
const cardOf = (items: CardCheckItem[], patch: Partial<CardRow> = {}): CardRow => ({
  id: "jump", number: 1, folderId: "f", title: "점프", request: "요청 본문", brief: "", attachments: [],
  status: "running", blockedKind: null, blockedDetail: null, positionKey: "a", queuePositionKey: null,
  assigneeKind: "session", assigneeAgentId: "agent-jump", assigneeUserId: null, assigneeSessionId: "owner",
  nodeId: "node", modelPreset: null, version: 1, archived: false,
  createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
  now: { text: "검수 중입니다", turn: "agent", ask: null, updatedAt: "2026-10-01T00:10:00Z", sessionId: "owner" },
  items, ...patch,
});
const detailOf = (card: CardRow, patch: Partial<CardDetail> = {}): CardDetail => ({ card, reports: [], questions: [], sessions: [], comments: [], ...patch });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  enableReactAct();
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  ({ container: host, root } = createDomView());
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  useCardStore.getState().reset();
  vi.unstubAllGlobals();
});

const seed = (detail: CardDetail) => {
  useCardStore.setState({ byId: { jump: detail.card }, details: { jump: detail }, loadCard: vi.fn().mockResolvedValue(detail) } as never);
};
const renderPane = async (detail: CardDetail) => {
  seed(detail);
  await act(() => root.render(<CardDetailPane cardId="jump" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()} />));
  await settle();
};
const scrollAway = async () => {
  const scroll = host.querySelector<HTMLElement>("[data-chronicle-scroll]")!;
  Object.defineProperty(scroll, "scrollHeight", { configurable: true, get: () => 1000 });
  Object.defineProperty(scroll, "clientHeight", { configurable: true, get: () => 300 });
  scroll.scrollTop = 100;
  await act(() => scroll.dispatchEvent(new Event("scroll")));
  await act(() => scroll.dispatchEvent(new Event("scroll")));
  return scroll;
};

it("shows the card status, session count and now line in the jump bar and updates them with the card", async () => {
  const card = cardOf([]);
  const sessions = [linked("owner", null, "running"), linked("child", "owner")];
  const detail = detailOf(card, { sessions });
  await renderPane(detail);

  const bar = host.querySelector<HTMLElement>('[data-testid="chronicle-jump"]')!;
  expect(bar).not.toBeNull();
  expect(bar.querySelector("[data-jump-status]")!.textContent).toBe("실행 중");
  const sessionChip = bar.querySelector("[data-jump-sessions]")!;
  expect(sessionChip.textContent).toContain("세션 2");
  expect(sessionChip.querySelector("[data-jump-live]")).not.toBeNull();
  const nowChip = bar.querySelector("[data-jump-now]")!;
  expect(nowChip.textContent).toContain("지금");
  expect(nowChip.textContent).toContain("검수 중입니다");

  const nextCard = cardOf([], { status: "review", now: { text: "새 지금 글", turn: "agent", ask: null, updatedAt: "2026-10-01T00:30:00Z", sessionId: "owner" } });
  const nextDetail = detailOf(nextCard, { sessions, questions: [openQuestion] });
  await act(() => useCardStore.setState(state => ({
    byId: { ...state.byId, jump: nextCard }, details: { ...state.details, jump: nextDetail },
  })));
  await settle();

  expect(host.querySelector("[data-jump-status]")!.textContent).toBe("검수 대기");
  const updatedNow = host.querySelector("[data-jump-now]")!;
  expect(updatedNow.textContent).toContain("내 차례");
  expect(updatedNow.textContent).toContain("새 지금 글");
});

it("opens the now box session tree from the session chip and no longer renders the floating latest or new-report chips", async () => {
  const card = cardOf([]);
  await renderPane(detailOf(card, { sessions: [linked("owner", null, "running"), linked("child", "owner")] }));

  const tree = () => host.querySelector('[role="group"][aria-label="계보"]');
  expect(tree()).toBeNull();
  const sessionChip = host.querySelector<HTMLButtonElement>("[data-jump-sessions]")!;
  expect(sessionChip.getAttribute("aria-expanded")).toBe("false");
  await act(() => sessionChip.click());
  expect(tree()).not.toBeNull();
  expect(sessionChip.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("[data-stream-latest]")).toBeNull();
  expect(host.querySelector("[data-stream-new-reports]")).toBeNull();
});

it("shows a new-report count on the latest chip when a report arrives while scrolled away and clears it on press", async () => {
  const card = cardOf([]);
  const detail = detailOf(card, { nowHistory: [{ id: "n1", text: "n1", turn: "agent", ask: null, at: "2026-10-01T01:00:00Z" }] });
  await renderPane(detail);
  const scroll = await scrollAway();

  const report = { id: "r1", title: "결과 보고", format: "markdown" as const, body: "결론", createdAt: "2026-10-01T05:00:00Z", sessionId: "owner" };
  await act(() => useCardStore.setState(state => ({
    details: { ...state.details, jump: { ...(state.details.jump as CardDetail), reports: [report] } },
  })));
  await settle();

  const chip = host.querySelector<HTMLButtonElement>("[data-jump-latest]")!;
  expect(chip.textContent).toBe("새 보고 1");
  await act(() => chip.click());
  expect(scroll.scrollTop).toBe(1000);
  expect(host.querySelector("[data-jump-latest]")!.textContent).toBe("최신");
});

it("redraws the stream for a new item revision with the same title, growing the chapter evidence count and the latest chip count", async () => {
  const first = item({ evidence: [image("first")], reportedAt: "2026-10-01T00:10:00Z" });
  const card = cardOf([first]);
  const detail = detailOf(card, { comments: [{ id: "c1", cardId: "jump", authorKind: "user", authorId: "director", sessionId: null, kind: "comment", body: "다음 지시", createdAt: "2026-10-01T02:00:00Z" }] });
  await renderPane(detail);
  const evidenceSummary = () => host.querySelector('[data-chapter-summary="evidence"]')?.textContent;
  expect(evidenceSummary()).toBe("증거 1");
  await scrollAway();

  const next = item({
    rev: 2, result: "새 결과", evidence: [image("second")], reportedAt: "2026-10-01T00:20:00Z",
    revisions: [{ rev: 1, result: "첫 결과", evidence: [image("first")], caveat: null, reportedAt: "2026-10-01T00:10:00Z" }],
  });
  const nextCard = cardOf([next]);
  const nextDetail = detailOf(nextCard, { comments: detail.comments });
  await act(() => useCardStore.setState(state => ({
    byId: { ...state.byId, jump: nextCard }, details: { ...state.details, jump: nextDetail },
  })));
  await settle();

  expect(evidenceSummary()).toBe("증거 2");
  expect(host.querySelector("[data-jump-latest]")!.textContent).toBe("새 보고 1");
  await act(() => (host.querySelector<HTMLElement>("[data-chapter-head]") as HTMLButtonElement).click());
  const report = [...host.querySelectorAll<HTMLElement>("[data-item-report]")].find(node => node.textContent?.includes("새 결과"))!;
  expect(report).not.toBeUndefined();
  expect(report.textContent).toContain("2판");
  expect(report.querySelector('img[src="https://example.test/second.png"]')).not.toBeNull();
});
