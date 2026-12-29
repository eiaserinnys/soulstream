/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardCheckItem, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardRail, type CardListControl } from "./CardRail";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

const isoMinutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function checkItem(id: number, display: CardCheckItem["display"], title: string, caveat: string | null = null): CardCheckItem {
  return {
    id,
    title,
    state: display === "confirmed" ? "done" : display === "dropped" ? "dropped" : display === "doing" ? "doing" : "todo",
    result: null,
    evidence: [],
    caveat,
    rev: 1,
    confirmed: display === "confirmed" ? { at: isoMinutesAgo(10), rev: 1 } : null,
    fixOpen: 0,
    reopened: null,
    from: null,
    createdAt: isoMinutesAgo(120),
    reportedAt: display === "reported" ? isoMinutesAgo(30) : null,
    display,
  };
}

function makeCard(overrides: Partial<CardRow> & Pick<CardRow, "id" | "title">): CardRow {
  return {
    folderId: "folder-alpha",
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
    nodeId: null,
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: isoMinutesAgo(300),
    updatedAt: isoMinutesAgo(120),
    statusChangedAt: isoMinutesAgo(120),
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

function railProps(overrides: Partial<CardListControl> = {}): CardListControl {
  return {
    cards: [],
    unreadIds: new Set<string>(),
    selectedCardId: "",
    folders,
    loading: false,
    onOpenCard: vi.fn(),
    onMarkSeen: vi.fn(),
    onMarkAllSeen: vi.fn(),
    ...overrides,
  };
}

describe("CardRail canonical rows", () => {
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

  it("lists canonical groups in TASK_STATUSES order and collapses todo and archived by default", async () => {
    const cards = [
      makeCard({ id: "card-running", title: "실행 카드", status: "running" }),
      makeCard({ id: "card-blocked", title: "질문 카드", status: "blocked", blockedKind: "question" }),
      makeCard({ id: "card-awaiting", title: "검증 카드", status: "awaiting_verification" }),
      makeCard({ id: "card-oversight", title: "총괄 검수 카드", status: "supervisor_review" }),
      makeCard({ id: "card-review", title: "검수 카드", status: "review" }),
      makeCard({ id: "card-queued", title: "대기 카드", status: "queued" }),
      makeCard({ id: "card-todo", title: "드래프트 카드", status: "todo" }),
      makeCard({ id: "card-hold", title: "보류 카드", status: "on_hold" }),
      makeCard({ id: "card-archived", title: "완료 카드", status: "done", statusChangedAt: new Date().toISOString() }),
    ];
    await view.render(<CardRail {...railProps({ cards })} />);

    const groupNames = Array.from(view.container.querySelectorAll<HTMLElement>("[data-rail-group]"))
      .map((group) => group.dataset.railGroup);
    expect(groupNames).toEqual([
      "running",
      "blocked",
      "awaiting_verification",
      "supervisor_review",
      "review",
      "queued",
      "todo",
      "on_hold",
      "archived",
    ]);

    const todoHead = view.container.querySelector<HTMLButtonElement>('[data-rail-group="todo"] .v3-card-rail-group-head')!;
    const archivedHead = view.container.querySelector<HTMLButtonElement>('[data-rail-group="archived"] .v3-card-rail-group-head')!;
    expect(todoHead.getAttribute("aria-expanded")).toBe("false");
    expect(archivedHead.getAttribute("aria-expanded")).toBe("false");
    expect(view.container.querySelector('[data-card-id="card-todo"]')).toBeNull();
    expect(view.container.querySelector('[data-card-id="card-archived"]')).toBeNull();

    await act(() => todoHead.click());
    expect(view.container.querySelector('[data-card-id="card-todo"]')).not.toBeNull();
  });

  it("shows held cards once in their own open section and moves them when the status changes", async () => {
    const groupsOf = (id: string) => Array.from(view.container.querySelectorAll<HTMLElement>(`[data-card-id="${id}"]`))
      .map((row) => row.closest<HTMLElement>("[data-rail-group]")?.dataset.railGroup);
    const renderWith = (status: CardRow["status"]) => view.render(<CardRail {...railProps({ cards: [
      makeCard({ id: "card-stay", title: "남는 보류 카드", status: "on_hold" }),
      makeCard({ id: "card-move", title: "옮길 카드", status, statusChangedAt: new Date().toISOString() }),
    ] })} />);

    await renderWith("on_hold");
    const held = view.container.querySelector<HTMLElement>('[data-rail-group="on_hold"]')!;
    expect(held.getAttribute("aria-label")).toBe("보류");
    expect(held.querySelector(".v3-card-rail-group-head")!.getAttribute("aria-expanded")).toBe("true");
    expect(held.querySelector("[data-dimmed]")).toBeNull();
    expect(groupsOf("card-move")).toEqual(["on_hold"]);
    expect(groupsOf("card-stay")).toEqual(["on_hold"]);

    await renderWith("running");
    expect(groupsOf("card-move")).toEqual(["running"]);
    expect(groupsOf("card-stay")).toEqual(["on_hold"]);

    await renderWith("done");
    expect(groupsOf("card-move")).toEqual([]);
    await act(() => view.container.querySelector<HTMLButtonElement>('[data-rail-group="archived"] .v3-card-rail-group-head')!.click());
    expect(groupsOf("card-move")).toEqual(["archived"]);
  });

  it("remembers that the on hold section was collapsed", async () => {
    window.localStorage.setItem("soulstream:card-rail-groups:v2", JSON.stringify({ collapsed: ["on_hold"] }));
    await view.render(<CardRail {...railProps({ cards: [makeCard({ id: "card-hold", title: "보류 카드", status: "on_hold" })] })} />);
    expect(view.container.querySelector('[data-rail-group="on_hold"] .v3-card-rail-group-head')!.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows folder name, elapsed time, item dots with confirmed count and blocked reason chips", async () => {
    const question = makeCard({
      id: "card-question",
      number: 21,
      title: "질문 막힘 카드",
      status: "blocked",
      blockedKind: "question",
      blockedDetail: "확인할 선택지가 있습니다.",
      items: [
        checkItem(1, "confirmed", "확인한 항목"),
        checkItem(2, "reported", "다시 볼 항목"),
        checkItem(3, "todo", "남은 항목"),
      ],
      nodeId: "node-sample",
      modelPreset: "model-sample",
    });
    const limit = makeCard({
      id: "card-limit",
      title: "한도 막힘 카드",
      status: "blocked",
      blockedKind: "limit",
    });
    const blocked = makeCard({
      id: "card-blocked",
      title: "막힘 카드",
      status: "blocked",
      blockedKind: "no_report",
    });
    const running = makeCard({
      id: "card-running",
      title: "실행 카드",
      status: "running",
      statusChangedAt: isoMinutesAgo(120),
    });
    await view.render(<CardRail {...railProps({ cards: [question, limit, blocked, running] })} />);

    const questionRow = view.container.querySelector<HTMLElement>('[data-card-id="card-question"]')!;
    expect(questionRow.querySelector(".v3-card-rail-heading .v3-card-rail-time")?.textContent).toBe("2시간 전");
    expect(questionRow.querySelector(".v3-card-rail-time time")?.getAttribute("dateTime")).toBe(question.statusChangedAt);
    expect(questionRow.querySelectorAll(".v3-card-progress-dot")).toHaveLength(2);
    expect(questionRow.querySelector(".v3-card-progress-count")?.textContent).toContain("확인 1");
    const questionChips = Array.from(questionRow.querySelectorAll(".v3-card-rail-now [data-slot='status-chip']"))
      .map((chip) => chip.textContent?.trim());
    expect(questionChips).toContain("질문");
    expect(questionRow.querySelector(".v3-card-rail-heading [data-slot='status-chip']")).toBeNull();
    const chips = questionRow.querySelector(".v3-card-rail-meta .v3-card-rail-chips")!;
    expect(chips).not.toBeNull();
    expect(chips.querySelector(".v3-card-rail-chip--folder.v3-card-rail-folder")?.textContent).toBe("가상 폴더");
    expect(chips.querySelector(".v3-card-rail-chip--folder")?.getAttribute("title")).toBe("가상 폴더");
    expect(chips.querySelector(".v3-card-rail-chip--node")?.textContent).toBe("node-sample");
    expect(chips.querySelector(".v3-card-rail-chip--node")?.getAttribute("title")).toBe("node-sample");
    expect(chips.querySelector(".v3-card-rail-chip--model")?.textContent).toBe("model-sample");
    expect(chips.querySelector(".v3-card-rail-chip--model")?.getAttribute("title")).toBe("model-sample");
    expect(questionRow.querySelector(".v3-card-rail-meta [data-slot='status-chip']")).toBeNull();
    expect(questionRow.querySelector(".v3-card-rail-meta-text")).toBeNull();

    const limitChips = Array.from(view.container.querySelectorAll('[data-card-id="card-limit"] .v3-card-rail-now [data-slot="status-chip"]'))
      .map((chip) => chip.textContent?.trim());
    expect(limitChips).toContain("한도 대기");

    const blockedChips = Array.from(view.container.querySelectorAll('[data-card-id="card-blocked"] .v3-card-rail-now [data-slot="status-chip"]'))
      .map((chip) => chip.textContent?.trim());
    expect(blockedChips).toContain("막힘");

    const runningRow = view.container.querySelector<HTMLElement>('[data-card-id="card-running"]')!;
    expect(runningRow.querySelector(".v3-card-rail-folder")?.textContent).toBe("가상 폴더");
    expect(runningRow.querySelectorAll(".v3-card-progress-dot")).toHaveLength(0);
  });

  it("keeps the elapsed time at the heading end and shows node and model chips in both branches", async () => {
    const card = makeCard({
      id: "card-constellation",
      number: 52,
      title: "별자리 카드",
      status: "running",
      statusChangedAt: isoMinutesAgo(120),
      assigneeAgent: {
        agentId: "agent-sample",
        nodeId: "node-agent",
        agentName: "가상 담당",
        portraitUrl: null,
        modelPreset: "preset-agent",
        modelLabel: "모델 에이전트",
      },
      nodeId: "node-base",
      modelPreset: "model-base",
      items: [checkItem(1, "doing", "진행 중 항목"), checkItem(2, "confirmed", "확인 항목")],
    });
    await view.render(<CardRail {...railProps({ cards: [card], folders: undefined })} statusMark={() => "run"} />);
    let row = view.container.querySelector<HTMLElement>('[data-card-id="card-constellation"]')!;
    expect(row.querySelector(".v3-card-rail-heading .mark.is-run")).not.toBeNull();
    const heading = row.querySelector(".v3-card-rail-heading")!;
    expect(heading.querySelector(".v3-card-rail-time")?.textContent).toBe("2시간 전");
    expect(heading.querySelector(".v3-card-rail-time time")?.getAttribute("dateTime")).toBe(card.statusChangedAt);
    expect(row.querySelector(".v3-card-rail-meta .v3-card-rail-time")).toBeNull();
    let chips = row.querySelector(".v3-card-rail-meta .v3-card-rail-chips")!;
    expect(chips.querySelector(".v3-card-rail-chip--node")?.textContent).toBe("node-agent");
    expect(chips.querySelector(".v3-card-rail-chip--model")?.textContent).toBe("모델 에이전트");
    expect(chips.querySelector(".v3-card-rail-folder")).toBeNull();
    expect(row.querySelectorAll(".v3-card-progress-dot")).toHaveLength(1);

    await view.render(<CardRail {...railProps({ cards: [card] })} statusMark={() => "run"} />);
    row = view.container.querySelector<HTMLElement>('[data-card-id="card-constellation"]')!;
    chips = row.querySelector(".v3-card-rail-meta .v3-card-rail-chips")!;
    expect(chips.querySelector(".v3-card-rail-chip--folder")?.textContent).toBe("가상 폴더");
    expect(chips.querySelector(".v3-card-rail-chip--node")?.textContent).toBe("node-agent");
    expect(chips.querySelector(".v3-card-rail-chip--model")?.textContent).toBe("모델 에이전트");

    await view.render(<CardRail {...railProps({ cards: [card], folders: undefined })} />);
    row = view.container.querySelector<HTMLElement>('[data-card-id="card-constellation"]')!;
    expect(row.querySelector(".v3-card-rail-heading .v3-card-rail-time")?.textContent).toBe("2시간 전");
    chips = row.querySelector(".v3-card-rail-meta .v3-card-rail-chips")!;
    expect(chips.querySelector(".v3-card-rail-chip--node")?.textContent).toBe("node-agent");
    expect(chips.querySelector(".v3-card-rail-chip--model")?.textContent).toBe("모델 에이전트");
    expect(chips.querySelector(".v3-card-rail-folder")).toBeNull();
  });

  it("renders the card reference insert button only when onInsertCardRef is provided", async () => {
    const cards = [
      makeCard({ id: "card-ref", number: 34, title: "참조 카드" }),
      makeCard({ id: "card-no-number", number: null, title: "번호 없는 카드" }),
    ];
    const onOpenCard = vi.fn();
    await view.render(<CardRail {...railProps({ cards, onOpenCard })} />);
    expect(view.container.querySelector(".v3-card-rail-ref")).toBeNull();
    expect(view.container.querySelector(".v3-card-rail-row-wrap")).toBeNull();

    const onInsertCardRef = vi.fn();
    await view.render(<CardRail {...railProps({ cards, onOpenCard, onInsertCardRef })} />);
    const refButtons = view.container.querySelectorAll<HTMLButtonElement>(".v3-card-rail-ref");
    expect(refButtons).toHaveLength(1);
    expect(refButtons[0].getAttribute("aria-label")).toContain("#34");
    expect(refButtons[0].closest(".v3-card-rail-row")).not.toBeNull();
    expect(refButtons[0].closest(".v3-card-rail-row-wrap")).not.toBeNull();
    await act(() => refButtons[0].click());
    expect(onInsertCardRef).toHaveBeenCalledWith(34);
    expect(onOpenCard).not.toHaveBeenCalled();

    const row = view.container.querySelector<HTMLButtonElement>('[data-card-id="card-ref"]')!;
    await act(() => row.click());
    expect(onOpenCard).toHaveBeenCalledWith("card-ref");
  });

  it("shows loading instead of an empty-state message and keeps errors retryable inside the rail", async () => {
    await view.render(<CardRail {...railProps({ cards: [], loading: true })} />);
    expect(view.container.querySelector('[data-slot="frame-loading"]')).not.toBeNull();
    expect(view.container.textContent).not.toMatch(/없습니다|0개/);

    const onRetry = vi.fn();
    await view.render(<CardRail {...railProps({ cards: [], error: "load failed", onRetry })} />);
    const alert = view.container.querySelector<HTMLElement>(".v3-card-rail-loading .v3-error-notice[role='alert']");
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toContain("카드를 불러오지 못했습니다.");
    expect(alert!.textContent).not.toContain("작업 목록을 불러오지 못했습니다.");
    const retry = Array.from(alert!.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("다시 불러오기"));
    expect(retry).toBeDefined();
    await act(() => retry!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
