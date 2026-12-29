/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import type { OrchestratorNode } from "../store/orchestrator-store";
import { ManagerCockpit, type ManagerCockpitProps } from "./ManagerCockpit";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

const isoMinutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function makeCard(overrides: Partial<CardRow> & Pick<CardRow, "id">): CardRow {
  return {
    folderId: "folder-alpha",
    title: overrides.id,
    request: "",
    brief: "",
    attachments: [],
    status: "running",
    blockedKind: null,
    blockedDetail: null,
    positionKey: "position-1",
    queuePositionKey: null,
    assigneeKind: "agent",
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: "node-a",
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: isoMinutesAgo(300),
    updatedAt: isoMinutesAgo(5),
    statusChangedAt: isoMinutesAgo(5),
    ...overrides,
  };
}

const folders: CatalogFolder[] = [
  { id: "folder-alpha", name: "가상 폴더 A", parentFolderId: null, sortOrder: 0, status: "open", version: 1, archived: false },
  { id: "folder-beta", name: "가상 폴더 B", parentFolderId: null, sortOrder: 1, status: "open", version: 1, archived: false },
];

const node = (nodeId: string): OrchestratorNode => ({
  nodeId, host: "fixture-node", port: 1, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 1,
});
const nodes = new Map<string, OrchestratorNode>([["node-a", node("node-a")], ["node-b", node("node-b")]]);
const connectivity: SessionNodeConnectivity = { ready: true, connectedNodeIds: new Set(["node-a", "node-b"]) };

function props(overrides: Partial<ManagerCockpitProps> = {}): ManagerCockpitProps {
  return {
    cards: [],
    folders,
    nodes,
    nodeConnectivity: connectivity,
    onOpenCard: vi.fn(),
    onOpenFolder: vi.fn(),
    ...overrides,
  };
}

describe("ManagerCockpit", () => {
  let view: DomView;

  beforeEach(() => {
    enableReactAct();
    view = createDomView();
  });

  afterEach(async () => { await view.dispose(); });

  const render = (overrides: Partial<ManagerCockpitProps> = {}) => view.render(<ManagerCockpit {...props(overrides)} />);

  it("shows live node and card summary, opens rows, inserts card references and opens folders", async () => {
    const onOpenCard = vi.fn();
    const onInsertRef = vi.fn();
    const onOpenFolder = vi.fn();
    const cards = [
      makeCard({
        id: "incident-card", number: 10, title: "장애 대응 카드", nodeId: "node-c", folderId: "folder-alpha",
        now: { text: "배포가 멈췄습니다", turn: "agent", ask: null, updatedAt: isoMinutesAgo(1), sessionId: null },
      }),
      makeCard({ id: "question-card", number: 11, title: "질문 카드", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "done-card", number: 12, title: "완료한 카드", status: "done", completedAt: isoMinutesAgo(5), statusChangedAt: isoMinutesAgo(5) }),
    ];
    await render({ cards, onOpenCard, onInsertRef, onOpenFolder });

    const statusBar = view.container.querySelector<HTMLElement>('[data-testid="cockpit-status-bar"]')!;
    expect(statusBar).not.toBeNull();
    expect(statusBar.dataset.connected).toBe("2");
    expect(statusBar.dataset.total).toBe("3");
    expect(statusBar.dataset.activeCards).toBe("2");
    expect(statusBar.dataset.doneCards).toBe("1");
    expect(statusBar.textContent).toContain("2/3");
    expect(statusBar.textContent).toContain("끊긴 노드 1개");
    expect(view.container.textContent).not.toContain("뺀 기록");
    expect(view.container.textContent).not.toContain("팀 건강");

    const row = view.container.querySelector<HTMLElement>('[data-card-id="incident-card"]')!;
    expect(row).not.toBeNull();
    expect(row.textContent).toContain("#10");
    expect(row.textContent).toContain("장애 대응 카드");
    expect(row.textContent).toContain("배포가 멈췄습니다");
    await act(async () => row.click());
    expect(onOpenCard).toHaveBeenCalledWith("incident-card");

    const refButton = Array.from(view.container.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.getAttribute("aria-label") === "#10 카드 참조 넣기")!;
    expect(refButton).toBeDefined();
    expect(row.contains(refButton)).toBe(false);
    expect(refButton.closest(".v3-cockpit-row-wrap")?.contains(row)).toBe(true);
    await act(async () => refButton.click());
    expect(onInsertRef).toHaveBeenCalledWith(10);
    expect(onOpenCard).toHaveBeenCalledTimes(1);

    const folderRow = view.container.querySelector<HTMLButtonElement>('[data-testid="cockpit-folder-row"][data-folder-id="folder-alpha"]')!;
    expect(folderRow).not.toBeNull();
    await act(async () => folderRow.click());
    expect(onOpenFolder).toHaveBeenCalledWith("folder-alpha");
  });

  it("collapses incidents to one row and expands with +N", async () => {
    const cards = [
      makeCard({ id: "incident-one", number: 20, title: "노드 끊김 카드", nodeId: "node-c" }),
      makeCard({ id: "incident-two", number: 21, title: "무응답 카드", status: "blocked", blockedKind: "no_report" }),
    ];
    await render({ cards });

    const incident = () => view.container.querySelector('[aria-label="지금 개입"]')!;
    expect(incident()).not.toBeNull();
    expect(incident().closest('[data-testid="cockpit-scroll"]')).toBeNull();
    expect(incident().previousElementSibling).toBe(view.container.querySelector('[data-testid="cockpit-status-bar"]'));
    expect(incident().querySelectorAll("[data-card-id]")).toHaveLength(1);
    expect(incident().querySelector('[data-card-id="incident-two"]')).toBeNull();

    const more = Array.from(incident().querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent?.trim() === "+1건")!;
    expect(more).toBeDefined();
    await act(async () => more.click());
    expect(incident().querySelectorAll("[data-card-id]")).toHaveLength(2);
    expect(incident().querySelector('[data-card-id="incident-two"]')).not.toBeNull();
  });

  it("renders mutually exclusive zones and hides empty ones", async () => {
    const onOpenCard = vi.fn();
    const reviewNow = { text: "Work is ready", ask: "Check the result", updatedAt: isoMinutesAgo(1), sessionId: null };
    const ownerReview = makeCard({
      id: "accept-one", number: 31, title: "검토 결과", status: "review",
      now: { ...reviewNow, turn: "user" },
    });
    const supervisorReview = makeCard({
      id: "review-by-agent", number: 34, status: "supervisor_review",
      now: { ...reviewNow, turn: "outside" },
    });
    const cards = [
      makeCard({ id: "ask-one", number: 30, title: "질문 대기", status: "blocked", blockedKind: "question" }),
      ownerReview,
      makeCard({ id: "accept-two", number: 32, title: "확인 대기", status: "awaiting_verification" }),
      supervisorReview,
      makeCard({ id: "blocked-one", number: 33, title: "한도 대기", status: "blocked", blockedKind: "limit" }),
    ];
    await render({ cards, onOpenCard });

    const ids = (section: string) => Array.from(view.container.querySelectorAll(`section[data-section="${section}"] [data-card-id]`))
      .map(element => (element as HTMLElement).dataset.cardId);
    expect(ids("ask")).toEqual(["ask-one"]);
    expect(ids("accept")).toEqual(["accept-one"]);
    const reviewRow = view.container.querySelector<HTMLElement>('[data-card-id="accept-one"]')!;
    await act(async () => reviewRow.click());
    expect(onOpenCard).toHaveBeenCalledWith("accept-one");
    expect(ids("blocked")).toEqual(["blocked-one"]);
    expect(view.container.querySelector('[aria-label="지금 개입"]')).toBeNull();
    expect(view.container.textContent).toContain("내 판단이 필요한 일");
    expect(view.container.textContent).toContain("인수할 결과");
    expect(view.container.textContent).toContain("막히거나 벗어난 일");
    expect(view.container.querySelector('[data-testid="cockpit-empty"]')).toBeNull();

    await render({ cards: [ownerReview] });
    expect(view.container.querySelector('section[data-section="ask"]')).toBeNull();
    expect(view.container.querySelector('section[data-section="blocked"]')).toBeNull();
    expect(view.container.querySelector('section[data-section="accept"]')).not.toBeNull();

    await render({ cards: [supervisorReview] });
    expect(view.container.querySelector('section[data-section="accept"]')).toBeNull();

    await render({ cards: [] });
    expect(view.container.querySelector('[data-testid="cockpit-empty"]')).not.toBeNull();
    expect(view.container.querySelectorAll("section[data-section]")).toHaveLength(0);
  });

  it("hides the empty cockpit message when the dock is expanded", async () => {
    await render({ cards: [], expanded: true });
    expect(view.container.querySelector('[data-testid="cockpit-empty"]')).toBeNull();

    await render({ cards: [], expanded: false });
    expect(view.container.querySelector('[data-testid="cockpit-empty"]')).not.toBeNull();
  });

  it("shows loading and error states in the same content slot without an empty message", async () => {
    await render({ loading: true, cards: [] });
    expect(view.container.querySelector('[role="status"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="cockpit-empty"]')).toBeNull();
    expect(view.container.textContent).not.toContain("지금 살펴볼 일이 없습니다.");

    const onRetry = vi.fn();
    await render({ error: "네트워크 오류", onRetry, cards: [] });
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(view.container.textContent).toContain("네트워크 오류");
    expect(view.container.querySelector('[data-testid="cockpit-empty"]')).toBeNull();
    const retry = Array.from(view.container.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent?.trim() === "다시 불러오기")!;
    expect(retry).toBeDefined();
    await act(async () => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("summarizes folders with progress, waiting and the latest completed card", async () => {
    const cards = [
      makeCard({ id: "alpha-running", folderId: "folder-alpha", status: "running" }),
      makeCard({ id: "alpha-queued", folderId: "folder-alpha", status: "queued" }),
      makeCard({ id: "alpha-done", folderId: "folder-alpha", status: "done", number: 33, title: "완료한 일", completedAt: isoMinutesAgo(5), statusChangedAt: isoMinutesAgo(5) }),
      makeCard({ id: "beta-done", folderId: "folder-beta", status: "done", number: 34, title: "베타 완료", completedAt: isoMinutesAgo(8), statusChangedAt: isoMinutesAgo(8) }),
    ];
    await render({ cards });

    const rows = Array.from(view.container.querySelectorAll<HTMLElement>('[data-testid="cockpit-folder-row"]'));
    expect(rows.map(row => row.dataset.folderId)).toEqual(["folder-alpha", "folder-beta"]);
    expect(rows[0]!.dataset.progressCount).toBe("1");
    expect(rows[0]!.dataset.waitingCount).toBe("1");
    expect(rows[0]!.textContent).toContain("가상 폴더 A");
    expect(rows[0]!.textContent).toContain("진행 1");
    expect(rows[0]!.textContent).toContain("대기 1");
    expect(rows[0]!.textContent).toContain("#33");
    expect(rows[0]!.textContent).toContain("완료한 일");
    expect(rows[0]!.textContent).toContain("5분 전");
    expect(rows[1]!.dataset.progressCount).toBe("0");
    expect(rows[1]!.dataset.waitingCount).toBe("0");
    expect(view.container.textContent).not.toContain("지난 7일");
  });

  it("keeps the status bar and one compact incident row when the dock is expanded", async () => {
    const cards = [
      makeCard({ id: "incident-one", number: 40, title: "노드 끊김 카드", nodeId: "node-c" }),
      makeCard({ id: "incident-two", number: 41, title: "무응답 카드", status: "blocked", blockedKind: "no_report" }),
      makeCard({ id: "ask-one", number: 42, title: "질문 대기", status: "blocked", blockedKind: "question" }),
    ];
    await render({ cards, expanded: true });

    expect(view.container.querySelector('[data-testid="cockpit-status-bar"]')).not.toBeNull();
    const incident = view.container.querySelector('[aria-label="지금 개입"]')!;
    expect(incident).not.toBeNull();
    const rows = incident.querySelectorAll<HTMLElement>("[data-card-id]");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dataset.compact).toBe("true");
    expect(incident.closest('[data-testid="cockpit-scroll"]')).toBeNull();
    expect(Array.from(incident.querySelectorAll("button")).some(button => button.textContent?.trim() === "+1건")).toBe(true);
    expect(view.container.querySelector('section[data-section="ask"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="cockpit-folder-row"]')).toBeNull();
  });
});
