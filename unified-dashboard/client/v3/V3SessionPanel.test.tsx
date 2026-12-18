/** @vitest-environment jsdom */
import { act, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { V3SessionPanel } from "./V3SessionPanel";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function makeCard(overrides: Partial<CardRow> & Pick<CardRow, "id" | "title" | "status">): CardRow {
  return {
    folderId: "folder-alpha",
    request: "",
    brief: "",
    attachments: [],
    blockedKind: null,
    blockedDetail: null,
    positionKey: "position-1",
    queuePositionKey: null,
    assigneeKind: "agent",
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: null,
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: iso(300),
    updatedAt: iso(60),
    statusChangedAt: iso(60),
    ...overrides,
  };
}

const folders: CatalogFolder[] = [
  {
    id: "folder-alpha",
    name: "가상 폴더",
    sortOrder: 0,
    status: "open",
    version: 1,
    archived: false,
  },
];

describe("V3SessionPanel right panel card list", () => {
  let view: DomView;

  beforeEach(() => {
    window.localStorage.clear();
    enableReactAct();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    view = createDomView();
  });

  afterEach(async () => {
    await view.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the canonical TASK_STATUSES groups with todo and archived collapsed by default", async () => {
    const cards = [
      makeCard({ id: "card-running", title: "실행 카드", status: "running" }),
      makeCard({ id: "card-blocked-question", title: "질문 막힘 카드", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "card-blocked-limit", title: "한도 막힘 카드", status: "blocked", blockedKind: "limit" }),
      makeCard({ id: "card-blocked", title: "막힘 카드", status: "blocked", blockedKind: "no_report" }),
      makeCard({ id: "card-awaiting", title: "검증 대기 카드", status: "awaiting_verification" }),
      makeCard({ id: "card-oversight", title: "총괄 검수 카드", status: "supervisor_review" }),
      makeCard({ id: "card-review", title: "검수 대기 카드", status: "review" }),
      makeCard({ id: "card-queued", title: "대기 카드", status: "queued" }),
      makeCard({ id: "card-todo", title: "드래프트 카드", status: "todo" }),
      makeCard({ id: "card-archived", title: "보관 카드", status: "on_hold" }),
    ];
    await view.render(<V3SessionPanel cards={cards} folders={folders} onOpenCard={vi.fn()} />);

    const panel = view.container.querySelector<HTMLElement>('[data-testid="v3-session-panel"]')!;
    expect(panel).not.toBeNull();
    expect(panel.getAttribute("aria-label")).toBe("세션");
    expect(panel.querySelector(".v3-session-row")).toBeNull();
    expect(panel.querySelector(".v3-card-rail")).not.toBeNull();

    const groupNames = Array.from(panel.querySelectorAll<HTMLElement>("[data-rail-group]"))
      .map((group) => group.dataset.railGroup);
    expect(groupNames).toEqual([
      "running",
      "blocked",
      "awaiting_verification",
      "supervisor_review",
      "review",
      "queued",
      "todo",
      "archived",
    ]);

    const todoHead = panel.querySelector<HTMLButtonElement>('[data-rail-group="todo"] .v3-card-rail-group-head')!;
    const archivedHead = panel.querySelector<HTMLButtonElement>('[data-rail-group="archived"] .v3-card-rail-group-head')!;
    expect(todoHead.getAttribute("aria-expanded")).toBe("false");
    expect(archivedHead.getAttribute("aria-expanded")).toBe("false");
    expect(panel.querySelector('[data-card-id="card-todo"]')).toBeNull();
    expect(panel.querySelector('[data-card-id="card-archived"]')).toBeNull();
    expect(panel.querySelector('[data-card-id="card-running"]')?.textContent).toContain("가상 폴더");

    await act(() => todoHead.click());
    expect(panel.querySelector('[data-card-id="card-todo"]')).not.toBeNull();
    expect(todoHead.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows the shared FrameLoading seat while loading and no empty-state wording", async () => {
    await view.render(<V3SessionPanel cards={[]} folders={folders} loading onOpenCard={vi.fn()} />);

    const panel = view.container.querySelector<HTMLElement>('[data-testid="v3-session-panel"]')!;
    const loading = panel.querySelector<HTMLElement>('[data-slot="frame-loading"]')!;
    expect(loading).not.toBeNull();
    expect(loading.getAttribute("role")).toBe("status");
    expect(loading.getAttribute("aria-label")).toBe("카드를 불러오는 중…");
    expect(loading.textContent).toContain("카드를 불러오는 중…");
    expect(panel.querySelector("[data-rail-group]")).toBeNull();
    expect(panel.textContent).not.toMatch(/없습니다|0개|불러오지 못했습니다/);

    await view.render(<V3SessionPanel cards={[]} folders={folders} loading={false} onOpenCard={vi.fn()} />);
    expect(panel.querySelector('[data-slot="frame-loading"]')).toBeNull();
  });

  it("shows the error and retry inside the panel", async () => {
    const onRetry = vi.fn();
    await view.render(
      <V3SessionPanel cards={[]} folders={folders} error="load failed" onRetry={onRetry} onOpenCard={vi.fn()} />,
    );

    const panel = view.container.querySelector<HTMLElement>('[data-testid="v3-session-panel"]')!;
    const alert = panel.querySelector<HTMLElement>(".v3-card-rail-loading .v3-error-notice[role='alert']")!;
    expect(alert).not.toBeNull();
    expect(alert.textContent).toContain("카드를 불러오지 못했습니다.");
    expect(alert.textContent).not.toContain("작업 목록을 불러오지 못했습니다.");
    const retry = Array.from(alert.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("다시 불러오기"));
    expect(retry).toBeDefined();
    await act(() => retry!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("opens a card by row click, marks the selected row current and forwards the ref slot", async () => {
    const onOpenCard = vi.fn();
    const onInsertCardRef = vi.fn();
    const panelRef = createRef<HTMLElement>();
    const cards = [
      makeCard({ id: "card-first", number: 41, title: "첫 카드", status: "running" }),
      makeCard({ id: "card-second", number: 42, title: "둘째 카드", status: "queued" }),
    ];
    await view.render(
      <V3SessionPanel
        ref={panelRef}
        cards={cards}
        folders={folders}
        selectedCardId="card-first"
        onOpenCard={onOpenCard}
        onInsertCardRef={onInsertCardRef}
      />,
    );

    const panel = view.container.querySelector<HTMLElement>('[data-testid="v3-session-panel"]')!;
    expect(panelRef.current).toBe(panel);
    expect(panel.querySelector('[data-card-id="card-first"]')?.getAttribute("aria-current")).toBe("true");

    const second = panel.querySelector<HTMLButtonElement>('[data-card-id="card-second"]')!;
    await act(() => second.click());
    expect(onOpenCard).toHaveBeenCalledWith("card-second");

    const refButton = panel.querySelector<HTMLButtonElement>(".v3-card-rail-ref")!;
    expect(refButton.getAttribute("aria-label")).toContain("#41");
    await act(() => refButton.click());
    expect(onInsertCardRef).toHaveBeenCalledWith(41);
  });
});
