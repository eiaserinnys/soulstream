/** @vitest-environment jsdom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardDetail, CardNowHistoryEntry, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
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
