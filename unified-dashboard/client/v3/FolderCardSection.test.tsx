/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import { enableReactAct } from "../tests/dom_test_helpers";
import { useCardNavigation } from "./card-navigation";

const mocks = vi.hoisted(() => ({
  membership: {
    cards: [] as CardRow[],
    loading: false,
    error: null as string | null,
    retry: vi.fn(),
  },
  completed: {
    doneByPeriod: {} as Record<string, CardRow[]>,
    loading: false,
    loaded: true,
    loadedPeriods: null as Set<string> | null,
    error: null as string | null,
    hasMore: false,
    loadMore: vi.fn(),
    retry: vi.fn(),
    setPeriod: vi.fn(),
    calls: [] as Array<{ folderId: string | undefined; enabled: boolean }>,
  },
}));

vi.mock("./use-card-membership", () => ({
  useCardMembership: () => mocks.membership,
}));

vi.mock("./use-completed-cards", async () => {
  const React = await import("react");
  return {
    useCompletedCards: (folderId: string | undefined, enabled: boolean) => {
      const [period, setPeriodState] = React.useState("7");
      mocks.completed.calls.push({ folderId, enabled });
      const setPeriod = (next: string) => {
        mocks.completed.setPeriod(next);
        setPeriodState(next);
      };
      return {
        cards: enabled ? mocks.completed.doneByPeriod[period] ?? [] : [],
        loading: mocks.completed.loading,
        loaded: enabled && (mocks.completed.loadedPeriods ? mocks.completed.loadedPeriods.has(period) : mocks.completed.loaded),
        error: mocks.completed.error,
        hasMore: mocks.completed.hasMore,
        loadMore: mocks.completed.loadMore,
        retry: mocks.completed.retry,
        setPeriod,
        period,
      };
    },
  };
});

vi.mock("./CardCreateDialog", () => ({
  CardCreateDialog: ({ onClose, initialFolderId }: { onClose(): void; initialFolderId?: string }) => (
    <div role="dialog" data-testid="create-dialog" data-initial-folder={initialFolderId}>
      새 카드 대화상자
      <button type="button" onClick={onClose}>닫기</button>
    </div>
  ),
}));

import { FolderCardSection } from "./FolderCardSection";

const NOW = Date.now();
const isoMinutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function makeCard(overrides: Partial<CardRow> & Pick<CardRow, "id" | "title">): CardRow {
  return {
    folderId: "folder-a",
    number: 100,
    request: "",
    brief: "",
    attachments: [],
    status: "running",
    blockedKind: null,
    blockedDetail: null,
    positionKey: `position-${overrides.id}`,
    queuePositionKey: null,
    assigneeKind: "agent",
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: "node-a",
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: isoMinutesAgo(600),
    updatedAt: isoMinutesAgo(20),
    statusChangedAt: isoMinutesAgo(20),
    ...overrides,
  };
}

const folders: CatalogFolder[] = [
  { id: "folder-a", name: "가상 폴더 A", parentFolderId: null, sortOrder: 0, status: "open", version: 1, archived: false },
];
const connectivity: SessionNodeConnectivity = { ready: true, connectedNodeIds: new Set(["node-a"]) };

let container: HTMLDivElement;
let root: Root;

enableReactAct();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.membership.cards = [];
  mocks.membership.loading = false;
  mocks.membership.error = null;
  mocks.membership.retry = vi.fn();
  mocks.completed.doneByPeriod = {};
  mocks.completed.loading = false;
  mocks.completed.loaded = true;
  mocks.completed.loadedPeriods = null;
  mocks.completed.error = null;
  mocks.completed.hasMore = false;
  mocks.completed.loadMore = vi.fn();
  mocks.completed.retry = vi.fn();
  mocks.completed.setPeriod = vi.fn();
  mocks.completed.calls = [];
  useCardNavigation.getState().close();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderSection(overrides: Partial<Parameters<typeof FolderCardSection>[0]> = {}) {
  await act(async () => {
    root.render(
      <FolderCardSection folderId="folder-a" folders={folders} nodeConnectivity={connectivity} {...overrides} />,
    );
  });
}

function buttonByText(text: string, scope: ParentNode = container): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find(item => item.textContent?.replace(/\s+/g, " ").trim() === text);
  if (!button) throw new Error(`Missing button: ${text}`);
  return button;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function section(group: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-group="${group}"]`);
}

function expectCountReserved(scope: ParentNode) {
  const count = scope.querySelector<HTMLElement>(".v3-folder-completed-count");
  expect(count).not.toBeNull();
  expect(count!.getAttribute("aria-hidden")).toBe("true");
  expect(count!.textContent).toBe("");
}

function expectCountShown(scope: ParentNode, text: string) {
  const count = scope.querySelector<HTMLElement>(".v3-folder-completed-count");
  expect(count).not.toBeNull();
  expect(count!.hasAttribute("aria-hidden")).toBe(false);
  expect(count!.textContent).toBe(text);
}

describe("FolderCardSection", () => {
  it("renders the active cockpit groups without folder chips, ref buttons, board controls or post-it grids", async () => {
    mocks.membership.cards = [
      makeCard({
        id: "incident-node", number: 101, title: "노드가 끊긴 카드", status: "running", nodeId: "node-down",
        assigneeAgent: { agentId: "agent-1", nodeId: "node-down", agentName: null, portraitUrl: null, modelPreset: null, modelLabel: null },
      }),
      makeCard({ id: "ask-question", number: 102, title: "질문 카드", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "accept-review", number: 103, title: "검수 카드", status: "review" }),
      makeCard({ id: "blocked-limit", number: 104, title: "한도 카드", status: "blocked", blockedKind: "limit" }),
      makeCard({ id: "work-running", number: 105, title: "실행 카드", status: "running" }),
      makeCard({ id: "work-on-hold", number: 106, title: "보류 카드", status: "on_hold" }),
      makeCard({ id: "cancelled-card", number: 107, title: "취소 카드", status: "cancelled", completedAt: isoMinutesAgo(30) }),
      makeCard({ id: "done-card", number: 108, title: "완료 카드", status: "done", completedAt: isoMinutesAgo(10) }),
      makeCard({ id: "archived-card", number: 109, title: "보관 카드", status: "blocked", blockedKind: "question", archived: true }),
    ];

    await renderSection();

    expect(container.querySelector(".v3-cockpit-incident")).not.toBeNull();
    expect(section("incidents")?.textContent).toContain("지금 개입");
    expect(Array.from(section("incidents")?.querySelectorAll<HTMLElement>("[data-card-id]") ?? []).map(row => row.dataset.cardId))
      .toEqual(["incident-node"]);
    expect(Array.from(section("ask")?.querySelectorAll<HTMLElement>("[data-card-id]") ?? []).map(row => row.dataset.cardId))
      .toEqual(["ask-question"]);
    expect(Array.from(section("accept")?.querySelectorAll<HTMLElement>("[data-card-id]") ?? []).map(row => row.dataset.cardId))
      .toEqual(["accept-review"]);
    expect(Array.from(section("blocked")?.querySelectorAll<HTMLElement>("[data-card-id]") ?? []).map(row => row.dataset.cardId))
      .toEqual(["blocked-limit"]);
    expect(Array.from(section("work")?.querySelectorAll<HTMLElement>("[data-card-id]") ?? []).map(row => row.dataset.cardId))
      .toEqual(["work-running", "work-on-hold"]);

    const headings = [
      section("ask")?.querySelector("h4")?.textContent,
      section("accept")?.querySelector("h4")?.textContent,
      section("blocked")?.querySelector("h4")?.textContent,
      section("work")?.querySelector("h4")?.textContent,
    ];
    expect(headings).toEqual(["내 판단이 필요한 일", "인수할 결과", "막히거나 벗어난 일", "진행 중과 대기열"]);

    expect(container.querySelector(".v3-cockpit-row-chip")).toBeNull();
    expect(container.querySelector(".v3-cockpit-row-ref")).toBeNull();
    expect(container.querySelector(".v3-postit-grid")).toBeNull();
    expect(container.querySelector(".v3-card-board")).toBeNull();
    expect(container.querySelector('[aria-label="일반 보기"]')).toBeNull();
    expect(container.querySelector('[aria-label="보드 확대"]')).toBeNull();
    expect(container.textContent).not.toContain("일반 보기");
    expect(container.textContent).not.toContain("보드 확대");
    expect(container.querySelector('[data-testid="folder-card-active-count"]')?.textContent).toMatch(/6/);
    expect(container.querySelector(".v3-folder-completed")).toBeNull();

    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.textContent).toContain("완료 포함");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.textContent).not.toContain("·");
    expect(container.querySelector('[aria-label="새 카드"]')).not.toBeNull();
    expect(mocks.completed.calls[0]).toEqual({ folderId: "folder-a", enabled: false });
  });

  it("turns on completed and cancelled cards, merges them by period, and folds the group", async () => {
    mocks.membership.cards = [
      makeCard({ id: "cancelled-recent", number: 201, title: "최근 취소", status: "cancelled", completedAt: isoMinutesAgo(60) }),
      makeCard({ id: "cancelled-old", number: 202, title: "오래된 취소", status: "cancelled", completedAt: isoMinutesAgo(11 * 24 * 60) }),
      makeCard({ id: "cancelled-ancient", number: 203, title: "아주 오래된 취소", status: "cancelled", completedAt: isoMinutesAgo(45 * 24 * 60) }),
    ];
    mocks.completed.doneByPeriod = {
      "7": [
        makeCard({ id: "done-recent", number: 204, title: "최근 완료", status: "done", completedAt: isoMinutesAgo(30) }),
        makeCard({ id: "cancelled-recent", number: 201, title: "중복 완료", status: "done", completedAt: isoMinutesAgo(60) }),
      ],
      "30": [
        makeCard({ id: "done-recent", number: 204, title: "최근 완료", status: "done", completedAt: isoMinutesAgo(30) }),
        makeCard({ id: "done-month", number: 205, title: "한 달 완료", status: "done", completedAt: isoMinutesAgo(10 * 24 * 60) }),
      ],
      "all": [
        makeCard({ id: "done-ancient", number: 206, title: "아주 오래된 완료", status: "done", completedAt: isoMinutesAgo(40 * 24 * 60) }),
      ],
    };

    await renderSection();
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await click(toggle);

    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(mocks.completed.calls.at(-1)).toEqual({ folderId: "folder-a", enabled: true });
    expect(container.querySelector('[data-testid="folder-card-active-count"]')?.textContent).toMatch(/0/);

    const completedGroup = container.querySelector<HTMLElement>(".v3-folder-completed")!;
    const fold = completedGroup.querySelector<HTMLButtonElement>(".v3-folder-completed-toggle")!;
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(fold.textContent).toContain("완료와 취소");
    expect(fold.textContent).not.toContain("·");

    const rows = () => Array.from(completedGroup.querySelectorAll<HTMLElement>(".v3-folder-done-row"));
    expect(rows().map(row => row.dataset.cardId)).toEqual(["done-recent", "cancelled-recent"]);
    expect(rows()[0]?.textContent).toContain("#204");
    expect(rows()[0]?.textContent).toContain("최근 완료");
    expect(rows()[0]?.querySelector("time")).not.toBeNull();
    expect(rows()[0]?.querySelector("[data-status-icon]")?.getAttribute("aria-label")).toBeTruthy();

    const periods = completedGroup.querySelector<HTMLElement>('[role="group"]')!;
    expect(Array.from(periods.querySelectorAll<HTMLButtonElement>("button")).map(button => [button.textContent, button.getAttribute("aria-pressed")]))
      .toEqual([["지난 7일", "true"], ["지난 30일", "false"], ["전체", "false"]]);
    expect(periods.querySelector(".v3-folder-done-period")?.getAttribute("data-period")).toBe("7");

    await click(buttonByText("지난 30일", completedGroup));
    expect(mocks.completed.setPeriod).toHaveBeenCalledWith("30");
    expect(rows().map(row => row.dataset.cardId)).toEqual(["done-recent", "cancelled-recent", "done-month", "cancelled-old"]);

    await click(buttonByText("전체", completedGroup));
    expect(mocks.completed.setPeriod).toHaveBeenCalledWith("all");
    expect(rows().map(row => row.dataset.cardId)).toEqual(["cancelled-recent", "cancelled-old", "done-ancient", "cancelled-ancient"]);

    await click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(completedGroup.querySelector(".v3-folder-done-rows")).toBeNull();
    expect(completedGroup.querySelector('[role="group"]')).toBeNull();

    await click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(rows().length).toBeGreaterThan(0);

    await click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(container.querySelector(".v3-folder-completed")).toBeNull();
    expect(mocks.completed.calls.at(-1)).toEqual({ folderId: "folder-a", enabled: false });
  });

  it("loads more completed cards and shows the completed empty state when the period has none", async () => {
    mocks.membership.cards = [makeCard({ id: "running", number: 1, title: "실행 중", status: "running" })];
    mocks.completed.doneByPeriod = { "7": [makeCard({ id: "done-1", number: 11, title: "완료 1", status: "done", completedAt: isoMinutesAgo(25) })] };
    mocks.completed.hasMore = true;

    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);
    const more = buttonByText("더 불러오기");
    await click(more);
    expect(mocks.completed.loadMore).toHaveBeenCalledTimes(1);

    await click(buttonByText("지난 30일"));
    expect(container.querySelector(".v3-folder-cards-completed-empty")?.textContent).toBe("이 기간에 끝난 카드가 없습니다.");
  });

  it("shows loading without empty wording and shows the active empty state only with completed off", async () => {
    mocks.membership.loading = true;
    await renderSection();

    expect(container.querySelector('[role="status"]')?.textContent).toContain("카드를 불러오는 중");
    expect(container.textContent).not.toContain("진행 중인 카드가 없습니다.");
    expect(container.textContent).not.toContain("이 기간에 끝난 카드가 없습니다.");
    expect(container.querySelector('[data-testid="folder-card-active-count"]')).toBeNull();

    mocks.membership.loading = false;
    await renderSection();
    expect(container.textContent).toContain("진행 중인 카드가 없습니다.");

    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);
    expect(container.textContent).not.toContain("진행 중인 카드가 없습니다.");
    expect(container.textContent).toContain("이 기간에 끝난 카드가 없습니다.");
  });

  it("isolates active and completed errors with independent retries", async () => {
    mocks.membership.cards = [makeCard({ id: "running", number: 1, title: "실행 중", status: "running" })];
    mocks.membership.error = "membership socket failed";
    mocks.completed.error = "completed socket failed";
    mocks.completed.loaded = false;
    await renderSection();

    let alerts = Array.from(container.querySelectorAll<HTMLElement>('[role="alert"]'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain("카드를 불러오지 못했습니다.");
    expect(section("work")?.textContent).toContain("실행 중");
    const membershipRetry = Array.from(alerts[0]!.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent === "다시 불러오기")!;
    await click(membershipRetry);
    expect(mocks.membership.retry).toHaveBeenCalledTimes(1);
    expect(mocks.completed.retry).not.toHaveBeenCalled();

    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);
    alerts = Array.from(container.querySelectorAll<HTMLElement>('[role="alert"]'));
    expect(alerts).toHaveLength(2);
    expect(alerts[1]?.textContent).toContain("완료 카드를 불러오지 못했습니다.");
    expect(container.textContent).not.toContain("이 기간에 끝난 카드가 없습니다.");
    expect(section("work")?.textContent).toContain("실행 중");
    const completedRetry = Array.from(alerts[1]!.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent === "다시 불러오기")!;
    await click(completedRetry);
    expect(mocks.completed.retry).toHaveBeenCalledTimes(1);
    expect(mocks.membership.retry).toHaveBeenCalledTimes(1);
  });

  it("does not show empty wording when membership fails before loading", async () => {
    mocks.membership.loading = true;
    mocks.membership.error = "failed";
    await renderSection();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("카드를 불러오지 못했습니다.");
    expect(container.textContent).not.toContain("진행 중인 카드가 없습니다.");
    expect(container.querySelector('[data-testid="folder-card-active-count"]')).toBeNull();
  });

  it("shows an inline completed loading state without an empty state", async () => {
    mocks.membership.cards = [makeCard({ id: "running", number: 1, title: "실행 중", status: "running" })];
    mocks.completed.loading = true;
    mocks.completed.loaded = false;
    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);

    const completedGroup = container.querySelector<HTMLElement>(".v3-folder-completed")!;
    expect(completedGroup.querySelector('[role="status"]')?.textContent).toContain("완료 카드를 불러오는 중");
    expect(completedGroup.textContent).not.toContain("이 기간에 끝난 카드가 없습니다.");
    expect(section("work")?.textContent).toContain("실행 중");
  });

  it("opens the card workspace from active and completed rows and returns focus after closing", async () => {
    mocks.membership.cards = [makeCard({ id: "active-card", number: 301, title: "실행 중 카드", status: "running" })];
    mocks.completed.doneByPeriod = { "7": [makeCard({ id: "done-card", number: 302, title: "완료 카드", status: "done", completedAt: isoMinutesAgo(5) })] };
    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);

    const activeRow = container.querySelector<HTMLElement>('[data-group="work"] [data-card-id="active-card"]')!;
    await click(activeRow);
    expect(useCardNavigation.getState().cardId).toBe("active-card");
    await act(async () => { useCardNavigation.getState().close(); });
    expect(document.activeElement).toBe(activeRow);

    const doneRow = container.querySelector<HTMLButtonElement>('.v3-folder-done-row[data-card-id="done-card"]')!;
    await click(doneRow);
    expect(useCardNavigation.getState().cardId).toBe("done-card");
    await act(async () => { useCardNavigation.getState().close(); });
    expect(document.activeElement).toBe(doneRow);
  });

  it("opens the card create dialog for the current folder from the new card button", async () => {
    await renderSection();
    const newCard = container.querySelector<HTMLButtonElement>('[aria-label="새 카드"]')!;
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await click(newCard);
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("새 카드 대화상자");
    expect(dialog?.dataset.initialFolder).toBe("folder-a");
    await click(buttonByText("닫기", dialog!));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps completed rows while loading more and marks the load more button busy and disabled", async () => {
    mocks.membership.cards = [makeCard({ id: "running", number: 1, title: "실행 중", status: "running" })];
    mocks.completed.doneByPeriod = { "7": [makeCard({ id: "done-1", number: 11, title: "완료 1", status: "done", completedAt: isoMinutesAgo(25) })] };
    mocks.completed.hasMore = true;
    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);
    expect(buttonByText("더 불러오기").disabled).toBe(false);

    mocks.completed.loading = true;
    await renderSection();
    const completedGroup = container.querySelector<HTMLElement>(".v3-folder-completed")!;
    expect(completedGroup.querySelector(".v3-folder-done-rows")?.textContent).toContain("완료 1");
    expect(completedGroup.textContent).not.toContain("완료 카드를 불러오는 중");
    const more = buttonByText("더 불러오기", completedGroup);
    expect(more.disabled).toBe(true);
    expect(more.getAttribute("aria-busy")).toBe("true");
  });

  it("hides the completed count before rows load or fail and keeps loaded rows under a completed error", async () => {
    mocks.membership.cards = [makeCard({ id: "running", number: 1, title: "실행 중", status: "running" })];
    mocks.completed.loading = true;
    mocks.completed.loaded = false;
    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);
    expectCountReserved(container);
    expect(container.querySelector(".v3-folder-completed")?.textContent).toContain("완료 카드를 불러오는 중");

    mocks.completed.loading = false;
    mocks.completed.error = "completed socket failed";
    mocks.completed.loaded = false;
    await renderSection();
    const failedGroup = container.querySelector<HTMLElement>(".v3-folder-completed")!;
    expectCountReserved(failedGroup);
    expect(failedGroup.querySelector('[role="alert"]')?.textContent).toContain("완료 카드를 불러오지 못했습니다.");

    mocks.completed.doneByPeriod = { "7": [makeCard({ id: "done-1", number: 11, title: "완료 1", status: "done", completedAt: isoMinutesAgo(25) })] };
    mocks.completed.loaded = true;
    await renderSection();
    const groupWithRows = container.querySelector<HTMLElement>(".v3-folder-completed")!;
    expectCountShown(groupWithRows, "1");
    expect(groupWithRows.querySelector('[role="alert"]')?.textContent).toContain("완료 카드를 불러오지 못했습니다.");
    expect(groupWithRows.querySelector(".v3-folder-done-rows")?.textContent).toContain("완료 1");
  });

  it("holds cancelled rows and the count back until the first completed page loads, then renders everything at once", async () => {
    mocks.membership.cards = [
      makeCard({ id: "running", number: 1, title: "실행 중", status: "running" }),
      makeCard({ id: "cancelled-recent", number: 401, title: "최근 취소", status: "cancelled", completedAt: isoMinutesAgo(120) }),
    ];
    mocks.completed.doneByPeriod = {
      "7": [makeCard({ id: "done-recent", number: 402, title: "최근 완료", status: "done", completedAt: isoMinutesAgo(30) })],
      "30": [
        makeCard({ id: "done-recent", number: 402, title: "최근 완료", status: "done", completedAt: isoMinutesAgo(30) }),
        makeCard({ id: "done-month", number: 403, title: "한 달 완료", status: "done", completedAt: isoMinutesAgo(10 * 24 * 60) }),
      ],
    };
    mocks.completed.loading = true;
    mocks.completed.loadedPeriods = new Set();
    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);

    const group = () => container.querySelector<HTMLElement>(".v3-folder-completed")!;
    expect(group().querySelector('[role="status"]')?.textContent).toContain("완료 카드를 불러오는 중");
    expect(group().querySelector(".v3-folder-done-row")).toBeNull();
    expectCountReserved(group());

    mocks.completed.loading = false;
    mocks.completed.loadedPeriods = new Set(["7"]);
    await renderSection();
    expect(group().querySelector('[role="status"]')).toBeNull();
    expect(Array.from(group().querySelectorAll<HTMLElement>(".v3-folder-done-row")).map(row => row.dataset.cardId))
      .toEqual(["done-recent", "cancelled-recent"]);
    expectCountShown(group(), "2");

    mocks.completed.loading = true;
    await click(buttonByText("지난 30일", group()));
    expect(group().querySelector('[role="status"]')?.textContent).toContain("완료 카드를 불러오는 중");
    expect(group().querySelector(".v3-folder-done-row")).toBeNull();
    expectCountReserved(group());

    mocks.completed.loading = false;
    mocks.completed.loadedPeriods = new Set(["7", "30"]);
    await renderSection();
    expect(Array.from(group().querySelectorAll<HTMLElement>(".v3-folder-done-row")).map(row => row.dataset.cardId))
      .toEqual(["done-recent", "cancelled-recent", "done-month"]);
    expectCountShown(group(), "3");
  });

  it("shows only the alert without cancelled rows or count when the first completed page fails", async () => {
    mocks.membership.cards = [
      makeCard({ id: "cancelled-recent", number: 401, title: "최근 취소", status: "cancelled", completedAt: isoMinutesAgo(120) }),
    ];
    mocks.completed.loaded = false;
    mocks.completed.error = "completed socket failed";
    await renderSection();
    await click(container.querySelector<HTMLButtonElement>('[role="switch"]')!);

    const group = container.querySelector<HTMLElement>(".v3-folder-completed")!;
    expect(group.querySelector('[role="alert"]')?.textContent).toContain("완료 카드를 불러오지 못했습니다.");
    expect(group.querySelector(".v3-folder-done-row")).toBeNull();
    expectCountReserved(group);
    expect(group.querySelector('[role="status"]')).toBeNull();
  });

  it("keeps group and completed title ids unique when two sections mount together", async () => {
    mocks.membership.cards = [makeCard({ id: "running", number: 1, title: "실행 중", status: "running" })];
    mocks.completed.doneByPeriod = { "7": [makeCard({ id: "done-1", number: 11, title: "완료 1", status: "done", completedAt: isoMinutesAgo(25) })] };
    await act(async () => {
      root.render(<>
        <FolderCardSection folderId="folder-a" folders={folders} nodeConnectivity={connectivity} />
        <FolderCardSection folderId="folder-a" folders={folders} nodeConnectivity={connectivity} />
      </>);
    });
    await click(container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[0]!);
    await click(container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1]!);

    const titles = Array.from(container.querySelectorAll<HTMLElement>(".v3-folder-card-group h4, .v3-folder-completed-head h4"));
    const ids = titles.map(title => title.id);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    const labelledBy = Array.from(container.querySelectorAll<HTMLElement>("[aria-labelledby]"))
      .flatMap(element => element.getAttribute("aria-labelledby")!.split(/\s+/));
    expect(labelledBy.length).toBeGreaterThanOrEqual(4);
    for (const id of labelledBy) expect(ids).toContain(id);
  });
});
