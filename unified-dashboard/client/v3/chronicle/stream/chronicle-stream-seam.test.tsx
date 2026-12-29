/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardComment, CardDetail, CardNowHistoryEntry, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardDetailPane } from "../../CardDetailPane";
import { createDomView, enableReactAct, settle } from "../../../tests/dom_test_helpers";

const page = vi.hoisted(() => vi.fn());
vi.mock("@seosoyoung/soul-ui/cards/card-api", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui/cards/card-api")>(), cardRequest: page,
}));
vi.mock("../../useCardSessionPages", async original => ({
  ...await original<typeof import("../../useCardSessionPages")>(), useCardSessionPages: () => ({ sessions: [], loading: false }),
}));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList", () => ({
  CardSessionVirtualList: ({ data, itemContent }: { data: unknown[]; itemContent: (index: number, row: unknown) => React.ReactNode }) =>
    <div>{data.map((row, index) => <div key={index}>{itemContent(index, row)}</div>)}</div>,
}));
vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: null }), useSessionListProvider: () => ({ sessions: [], loading: false }),
}));

const card = {
  id: "seam", number: 1, folderId: "f", title: "이음매", request: "요청 본문", brief: "", attachments: [],
  status: "running", blockedKind: null, blockedDetail: null, positionKey: "a", queuePositionKey: null,
  assigneeKind: null, assigneeAgentId: null, assigneeUserId: null, assigneeSessionId: null,
  nodeId: null, modelPreset: null, version: 1, archived: false,
  createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
} as CardRow;
const record = (id: string, at: string): CardNowHistoryEntry => ({ id, text: id, turn: "agent", ask: null, at });
const commentOf = (id: string, body: string, createdAt: string, authorKind: "user" | "agent"): CardComment =>
  ({ id, cardId: "seam", authorKind, authorId: authorKind, sessionId: null, kind: "comment", body, createdAt });
const olderRecords = (count: number): CardNowHistoryEntry[] => Array.from({ length: count }, (_, index) =>
  record(`older-${index + 1}`, `2026-10-01T01:${String((index + 1) * 4).padStart(2, "0")}:00Z`));
const chapterStates = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLElement>("[data-chapter]")].map(node => node.dataset.open);
const loadButton = (scope: HTMLElement) => [...scope.querySelectorAll("button")].find(button => button.textContent === "불러오기")!;
const detail: CardDetail = {
  card, reports: [], questions: [], sessions: [], comments: [],
  nowHistory: [record("n3", "2026-10-01T03:00:00Z"), record("n4", "2026-10-01T04:00:00Z")],
  nowHistoryTotal: 4, nowHistoryCursor: "page-2",
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  enableReactAct();
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  ({ container: host, root } = createDomView());
  useCardStore.setState({ byId: { seam: card }, details: { seam: detail }, loadCard: vi.fn().mockResolvedValue(detail) });
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  useCardStore.getState().reset();
  vi.unstubAllGlobals();
  page.mockReset();
});

it("loads the earlier records with the saved cursor, merges them without duplicates and drops the seam", async () => {
  let resolvePage!: (value: { items: CardNowHistoryEntry[]; nextCursor: string | null }) => void;
  page.mockImplementation(() => new Promise(resolve => { resolvePage = resolve; }));
  await act(() => root.render(<CardDetailPane cardId="seam" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()} />));
  await settle();

  const seamText = host.querySelector("[data-stream-seam]")!.textContent;
  expect(seamText).toContain("이전 기록 2건");
  const load = [...host.querySelectorAll("button")].find(button => button.textContent === "불러오기")!;
  await act(() => load.click());
  expect(page.mock.calls[0]![0]).toBe("/api/cards/seam/now-history?cursor=page-2");
  expect(host.querySelector("[data-stream-seam]")!.textContent).toContain("불러오는 중");

  await act(async () => { resolvePage({ items: [record("n1", "2026-10-01T01:00:00Z"), record("n2", "2026-10-01T02:00:00Z")], nextCursor: null }); await Promise.resolve(); });
  const shown = [...host.querySelectorAll(".pas-rt-milestone-text")].map(node => node.textContent);
  expect(shown).toEqual(["n1", "n2", "n3", "n4"]);
  expect(new Set(shown).size).toBe(4);
  expect(host.querySelector("[data-stream-seam]")).toBeNull();
});

it("opens the chapter and work group that received the loaded records, leaving other collapsed chapters closed", async () => {
  let resolvePage!: (value: { items: CardNowHistoryEntry[]; nextCursor: string | null }) => void;
  page.mockImplementation(() => new Promise(resolve => { resolvePage = resolve; }));
  useCardStore.setState({
    byId: { seam: card },
    details: { seam: { ...detail, comments: [
      commentOf("c1", "일곱 시 지시입니다", "2026-10-01T07:00:00Z", "user"),
      commentOf("a1", "여덟 시 응답입니다", "2026-10-01T08:00:00Z", "agent"),
      commentOf("c2", "아홉 시 지시입니다", "2026-10-01T09:00:00Z", "user"),
    ], nowHistory: [], nowHistoryTotal: 8, nowHistoryCursor: "page-2" } },
  });
  await act(() => root.render(<CardDetailPane cardId="seam" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()} />));
  await settle();
  expect(chapterStates(host)).toEqual(["false", "false", "true"]);

  await act(() => loadButton(host).click());
  await act(async () => { resolvePage({ items: olderRecords(8), nextCursor: null }); await Promise.resolve(); });

  expect(chapterStates(host)).toEqual(["true", "false", "true"]);
  expect(host.textContent).toContain("older-1");
  expect(host.textContent).toContain("older-8");
  const toggle = host.querySelector<HTMLButtonElement>(".pas-rt-notes-toggle")!;
  expect(toggle.textContent).toContain("8");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

it("opens the work group inside an already open chapter", async () => {
  let resolvePage!: (value: { items: CardNowHistoryEntry[]; nextCursor: string | null }) => void;
  page.mockImplementation(() => new Promise(resolve => { resolvePage = resolve; }));
  const report: CardReport = { id: "r1", title: "결과 보고", format: "markdown", body: "보고 본문", createdAt: "2026-10-01T05:00:00Z", sessionId: null };
  useCardStore.setState({
    byId: { seam: card },
    details: { seam: { ...detail, comments: [], reports: [report], nowHistory: [], nowHistoryTotal: 4, nowHistoryCursor: "page-2" } },
  });
  await act(() => root.render(<CardDetailPane cardId="seam" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()} />));
  await settle();
  expect(chapterStates(host)).toEqual(["true"]);

  await act(() => loadButton(host).click());
  await act(async () => { resolvePage({ items: olderRecords(4), nextCursor: null }); await Promise.resolve(); });

  expect(chapterStates(host)).toEqual(["true"]);
  expect(host.textContent).toContain("older-1");
  const toggle = host.querySelector<HTMLButtonElement>(".pas-rt-notes-toggle")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

it("does not follow the bottom when older records grow the timeline immediately after opening", async () => {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { observers.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  page.mockResolvedValue({ items: olderRecords(2), nextCursor: null });
  await act(() => root.render(<CardDetailPane cardId="seam" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()} />));
  await settle();
  const scroll = host.querySelector<HTMLElement>("[data-chronicle-scroll]")!;
  let height = 1000;
  Object.defineProperty(scroll, "scrollHeight", { get: () => height });
  const resize = () => act(() => observers.forEach(callback => callback([], {} as ResizeObserver)));
  await resize();
  expect(scroll.scrollTop).toBe(height);
  await act(() => loadButton(host).click());
  await settle();
  expect(host.querySelector("[data-stream-seam]")).toBeNull();
  height = 2000;
  await resize();
  expect(scroll.scrollTop).toBeLessThan(height);
});

it("keeps the first loaded record in place as content grows until the user presses the scroll area", async () => {
  const observers = new Set<ResizeObserverCallback>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe() { observers.add(this.callback); }
    unobserve() {}
    disconnect() { observers.delete(this.callback); }
  });
  page.mockResolvedValue({ items: olderRecords(2), nextCursor: null });
  await act(() => root.render(<CardDetailPane cardId="seam" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()} />));
  await settle();
  const scroll = host.querySelector<HTMLElement>("[data-chronicle-scroll]")!;
  await act(() => loadButton(host).click());
  const first = host.querySelector<HTMLElement>('[data-now-id="older-1"]')!;
  let growth = 0;
  vi.spyOn(first, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, growth - scroll.scrollTop, 100, 20));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const initial = scroll.scrollTop;
  const initialTop = first.getBoundingClientRect().top;
  const grow = () => act(() => {
    growth += 300;
    observers.forEach(callback => callback([], {} as ResizeObserver));
  });
  await grow();
  expect(scroll.scrollTop).toBe(initial + 300);
  expect(first.getBoundingClientRect().top).toBe(initialTop);
  scroll.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  await grow();
  expect(scroll.scrollTop).toBe(initial + 300);
});
