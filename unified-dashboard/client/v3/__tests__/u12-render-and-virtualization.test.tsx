/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDashboardStore, type SessionSummary } from "@seosoyoung/soul-ui";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { CatalogState } from "@shared/types";
import { CardBoard } from "../CardBoard";
import { CardRail } from "../CardRail";
import { CardTimeline } from "../CardTimeline";
import type { RunTreeNode } from "../folder-workspace-run-model";
import { PersistentSessionTaskList } from "../PersistentSessionTaskList";
import { SessionRunList } from "../SessionRunList";
import { useDashboardCatalog } from "../V3DashboardLayout";
import { V3SessionPanel } from "../V3SessionPanel";
import { createDomView, enableReactAct, type DomView } from "../../tests/dom_test_helpers";

const COUNT = 120;
const at = "2026-01-01T00:00:00Z";
const indexes = Array.from({ length: COUNT }, (_, index) => index);

const card = (index: number): CardRow => ({
  id: `card-${index}`, number: index, folderId: "folder", title: `카드 ${index}`, request: "", brief: "",
  attachments: [], status: "running", blockedKind: null, blockedDetail: null,
  positionKey: String(index).padStart(4, "0"), queuePositionKey: null, assigneeKind: "session",
  assigneeAgentId: "agent-a", assigneeUserId: null, assigneeSessionId: "owner", nodeId: "node-a",
  modelPreset: "preset-a", version: 1, archived: false, createdAt: at, updatedAt: at,
});
const cards = indexes.map(card);
const session = (index: number): SessionSummary => ({
  agentSessionId: `session-${index}`, status: "running", eventCount: 1, nodeId: "node-a", createdAt: at,
});
const sessions = indexes.map(session);

let view: DomView;
beforeEach(() => {
  enableReactAct();
  window.localStorage.clear();
  window.matchMedia = vi.fn().mockImplementation((media: string) => ({
    matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  view = createDomView();
});
afterEach(async () => {
  await view.dispose();
  vi.unstubAllGlobals();
});

const lists: [string, string, () => ReactNode][] = [
  ["CardRail", ".v3-card-rail-row", () => <CardRail cards={cards} unreadIds={new Set()} selectedCardId=""
    onOpenCard={() => undefined} onMarkSeen={() => undefined} onMarkAllSeen={() => undefined} />],
  ["CardBoard", "[data-board-row]", () => <CardBoard cards={cards} renderCard={row => <div data-board-row>{row.title}</div>} />],
  ["CardTimeline", "[data-card-entry]", () => <CardTimeline card={card(0)} portraitUrl={null} commentsOnly detail={{
    card: card(0), reports: [], questions: [], sessions: [],
    comments: indexes.map(index => ({ id: `comment-${index}`, body: `글 ${index}`, authorKind: "user", kind: "comment", createdAt: at })),
  } as unknown as CardDetail} />],
  ["SessionRunList", ".v3-run-row", () => <SessionRunList activeSessionId={null} onOpenSession={() => undefined}
    tree={sessions.map((row, index): RunTreeNode => ({ session: row, runNumber: index + 1, loadState: "ready", children: [] }))} />],
  ["PersistentSessionTaskList", ".v3-card-summary-row", () => <PersistentSessionTaskList cards={cards} onOpenCard={() => undefined} />],
  ["V3SessionPanel", '[data-testid^="v3-session-row-"]', () => <V3SessionPanel sessions={sessions} folders={[]}
    nodeConnectivity={{ ready: true, connectedNodeIds: new Set(["node-a"]) }} activeSessionId={null}
    onOpenSession={() => undefined} onAcknowledged={() => undefined} />],
];

describe("대량 목록 가상화", () => {
  it.each(lists)("%s는 120건을 한꺼번에 DOM에 깔지 않는다", async (_name, selector, element) => {
    await view.render(element());
    const mounted = view.container.querySelectorAll(selector).length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(COUNT);
  });

  it("30건 이하 목록은 모두 그대로 그린다", async () => {
    await view.render(<SessionRunList activeSessionId={null} onOpenSession={() => undefined}
      tree={sessions.slice(0, 30).map((row, index): RunTreeNode => ({ session: row, runNumber: index + 1, loadState: "ready", children: [] }))} />);
    expect(view.container.querySelectorAll(".v3-run-list > div")).toHaveLength(30);
    expect(view.container.querySelector("[data-virtuoso-scroller]")).toBeNull();
  });
});

describe("카탈로그 구독 분리", () => {
  const catalog: CatalogState = { folders: [], sessions: {}, sessionList: [], boardItems: [] };
  afterEach(() => useDashboardStore.setState({ catalog: null }));

  it("화면이 읽지 않는 카탈로그 필드 갱신에는 다시 그리지 않는다", async () => {
    let renders = 0;
    function Probe() {
      renders += 1;
      return <span>{useDashboardCatalog()?.folders.length ?? "-"}</span>;
    }
    useDashboardStore.setState({ catalog });
    await view.render(<Probe />);

    await act(async () => useDashboardStore.setState({ catalog: { ...catalog, boardItems: [] } }));
    await act(async () => useDashboardStore.setState(state => ({ catalogVersion: state.catalogVersion + 1 })));
    expect(renders).toBe(1);

    await act(async () => useDashboardStore.setState({
      catalog: { ...catalog, folders: [{ id: "folder-a", name: "폴더", sortOrder: 0, status: "open", version: 1, archived: false }] },
    }));
    expect(renders).toBe(2);
    expect(view.container.textContent).toBe("1");
  });
});
