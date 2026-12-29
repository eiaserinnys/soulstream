/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardApiError } from "@seosoyoung/soul-ui/cards/card-api";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import type { CardComment, CardDetail, CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import { CardDetailPane } from "../../CardDetailPane";
import { createDomView, enableReactAct } from "../../../tests/dom_test_helpers";

const pending = vi.hoisted(() => [] as { resolve(value: unknown): void; reject(error: unknown): void }[]);
vi.mock("@seosoyoung/soul-ui/cards/card-api", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui/cards/card-api")>(),
  cardRequest: vi.fn(() => new Promise((resolve, reject) => pending.push({ resolve, reject }))),
}));
vi.mock("../../useCardSessionPages", async original => ({
  ...await original<typeof import("../../useCardSessionPages")>(),
  useCardSessionPages: () => ({ sessions: [], loading: false }),
}));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList", () => ({
  CardSessionVirtualList: ({ data, itemContent }: any) => <div>{data.map((row: any, index: number) => <div key={index}>{itemContent(index, row)}</div>)}</div>,
}));
vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: null }),
  useSessionListProvider: () => ({ sessions: [], loading: false }),
}));

const card = {
  id: "inherit", folderId: "f", title: "행 제목", request: "요청", brief: null, status: "running",
  blockedKind: null, version: 1, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
  nodeId: "node", assigneeSessionId: "owner", assigneeAgentId: "agent-q", modelPreset: "sol",
} as unknown as CardDetail["card"];
const at = (minute: number) => `2026-10-01T00:${String(minute).padStart(2, "0")}:00Z`;
const question = (patch: Partial<CardQuestion> & { id: string }): CardQuestion => ({
  text: "질문 본문", options: ["답변"], answer: null, askedAt: at(1), answeredAt: null, ...patch,
});
const detail = (questions: CardQuestion[], comments: CardComment[] = []): CardDetail => ({
  card, sessions: [], comments, questions, reports: [],
});

const realMutate = useCardStore.getState().mutate;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  useCardStore.setState({ mutate: realMutate });
  pending.length = 0;
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  useDashboardStore.setState({ drafts: {} });
  enableReactAct();
  ({ container, root } = createDomView());
  useCardStore.setState({ byId: { inherit: card }, details: {}, loadCard: vi.fn().mockResolvedValue(detail([])) });
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  useCardStore.getState().reset();
  vi.restoreAllMocks();
});

const render = async (value: CardDetail) => {
  useCardStore.setState({ byId: { inherit: value.card }, details: { inherit: value }, loadCard: vi.fn().mockResolvedValue(value) });
  await act(() => root.render(<CardDetailPane cardId="inherit" folders={[]} onClose={() => {}} onOpenSession={() => {}} />));
  await act(() => { for (const head of [...container.querySelectorAll<HTMLButtonElement>("[data-chapter-head]")]) head.click(); });
};
const dock = () => container.querySelector<HTMLElement>("[data-question-dock-head]")!;
const switchTo = async (label: string) => {
  const button = [...dock().querySelectorAll<HTMLButtonElement>("[data-question-switch]")].find(node => node.textContent?.startsWith(label));
  await act(() => button!.click());
};
const decide = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-testid="card-decide-bar"] button')].find(node => node.textContent === label)!;
const type = async (value: string) => {
  const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
  await act(() => textarea.dispatchEvent(new Event("input", { bubbles: true })));
  return textarea;
};
const send = async () => {
  const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => { textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
};
const unfold = async () => { await act(() => container.querySelector<HTMLButtonElement>("[data-card-answer-freely]")!.click()); };
const waitFor = async (check: () => boolean) => {
  for (let index = 0; index < 20; index += 1) {
    if (check()) return;
    await act(async () => { await Promise.resolve(); });
  }
};

describe("크로니클 질문 카드와 도크", () => {
  it("두 질문을 전환하고 질문마다 초안을 따로 둔다", async () => {
    const first = question({ id: "first", title: "먼저 물은 질문", options: ["첫째 답"], askedAt: at(1) });
    const second = question({ id: "second", title: "나중에 물은 질문", options: ["둘째 답"], askedAt: at(2) });
    const closedSecond = { ...second, answer: "둘째 답", selectedOption: "둘째 답", answeredAt: at(9) };
    const mutate = vi.fn().mockImplementation(async () => {
      useCardStore.setState({ details: { inherit: detail([first, closedSecond]) } });
      return detail([first, closedSecond]);
    });
    useCardStore.setState({ mutate });
    await render(detail([first, second]));

    expect([...dock().querySelectorAll("[data-question-switch]")].map(node => node.textContent)).toEqual(["질문 1/2", "질문 2/2"]);
    expect(dock().querySelector("[data-question-dock-title]")?.textContent).toBe("먼저 물은 질문");
    await switchTo("질문 2/2");
    expect(dock().querySelector("[data-question-dock-title]")?.textContent).toBe("나중에 물은 질문");
    await unfold();
    await type("둘째 초안");
    expect(useDashboardStore.getState().drafts["composer:card-comment:inherit:question:second"]).toBe("둘째 초안");
    await switchTo("질문 1/2");
    expect(container.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("");
    await type("첫째 초안");
    expect(useDashboardStore.getState().drafts["composer:card-comment:inherit:question:first"]).toBe("첫째 초안");
    for (const node of dock().querySelectorAll<HTMLElement>("[data-question-switch]")) expect(node.dataset.hasDraft).toBe("true");
    await switchTo("질문 1/2");
    expect(container.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("첫째 초안");
    await switchTo("질문 2/2");
    expect(container.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("둘째 초안");
    await act(() => container.querySelector<HTMLTextAreaElement>("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await act(async () => { decide("둘째 답").click(); await Promise.resolve(); });
    expect(mutate).toHaveBeenCalledWith("inherit", "/questions/second/answer", expect.objectContaining({ option: "둘째 답" }), "POST", expect.any(Function));
    await waitFor(() => dock().querySelector("[data-question-dock-title]")?.textContent === "먼저 물은 질문");
    expect(dock().querySelector("[data-question-dock-title]")?.textContent).toBe("먼저 물은 질문");
    expect(dock().querySelectorAll("[data-question-switch]")).toHaveLength(0);
  });

  it("선택지 답을 서버 응답 전에 보이고 실패하면 그 질문으로 돌아온다", async () => {
    const only = question({ id: "q", title: "어느 안으로 할까요?", options: ["첫 안", "둘째 안"] });
    await render(detail([only]));

    await act(async () => { decide("첫 안").click(); await Promise.resolve(); });
    await waitFor(() => container.querySelector<HTMLElement>('[data-question-card="q"]')?.dataset.questionState === "answered");
    const answered = container.querySelector<HTMLElement>('[data-question-card="q"]')!;
    expect(answered.dataset.questionState).toBe("answered");
    expect(answered.querySelector("[data-question-answer-row]")?.textContent).toContain("받은 답");
    expect(answered.querySelector("[data-question-answer-row]")?.textContent).toContain("첫 안");
    expect(container.querySelector("[data-question-dock-head]")).toBeNull();

    await act(async () => { pending.at(-1)!.reject(new CardApiError("전송 실패", 400)); await Promise.resolve(); });
    await waitFor(() => container.querySelector<HTMLElement>('[data-question-card="q"]')?.dataset.questionState === "open" && Boolean(dock()));
    expect(container.querySelector<HTMLElement>('[data-question-card="q"]')!.dataset.questionState).toBe("open");
    expect(dock().querySelector("[data-question-dock-title]")?.textContent).toBe("어느 안으로 할까요?");
    expect(container.querySelector('[data-testid="card-decide-bar"] [role="alert"]')?.textContent).toBe("답을 보내지 못했습니다.");
  });

  it("답한 질문에 덧붙이면 그 질문 글타래에 덧붙임으로 보인다", async () => {
    const answered = question({ id: "q", title: "어느 안으로 할까요?", options: ["파일로 옮기기"], answer: "파일로 옮기기", selectedOption: "파일로 옮기기", askedAt: at(1), answeredAt: at(2) });
    const addComment = vi.fn().mockResolvedValue(undefined);
    useCardStore.setState({ addComment });
    await render(detail([answered, question({ id: "other", askedAt: at(3) })]));

    await act(() => container.querySelector<HTMLButtonElement>("[data-card-question-append]")!.click());
    const chip = container.querySelector<HTMLElement>("[data-card-input-target]")!;
    expect(chip.textContent).toContain("덧붙이기");
    expect(chip.textContent).toContain(answered.title);
    await type("추가 설명");
    await send();
    expect(addComment).toHaveBeenCalledWith("inherit", "추가 설명", expect.any(String), undefined, "q", expect.any(Function));

    await act(() => useCardStore.setState({ details: { inherit: detail([answered], [
      { id: "append-1", cardId: "inherit", authorKind: "user", authorId: "sample", sessionId: null, kind: "comment", questionId: "q", body: "추가 설명", createdAt: at(3) },
    ]) } }));
    const line = container.querySelector<HTMLElement>('[data-question-card="q"] [data-author="user"]')!;
    expect(line.querySelector(".v3-card-question-thread-label span")?.textContent).toBe("덧붙임");
    expect(line.querySelector("time")?.textContent).not.toBe("");
  });

  it("철회 질문은 원문을 펼치기 전까지 본문을 감추고 글타래 라벨과 긴 본문 더 보기를 보인다", async () => {
    const withdrawn = question({ id: "withdrawn", title: "어느 안으로 할까요?", text: "철회한 본문", options: ["A안", "B안"], withdrawnAt: at(4), withdrawalReason: "방향이 바뀌었습니다" });
    const long = question({ id: "long", title: "긴 질문", text: "가".repeat(130), askedAt: at(1) });
    const comments: CardComment[] = [
      { id: "t1", cardId: "inherit", authorKind: "user", authorId: "sample", sessionId: null, kind: "comment", questionId: "long", body: "무슨 뜻인가요?", createdAt: at(2) },
      { id: "t2", cardId: "inherit", authorKind: "agent", authorId: "agent-q", sessionId: null, kind: "comment", questionId: "long", body: "이렇게 하면 됩니다.", createdAt: at(3) },
      { id: "t3", cardId: "inherit", authorKind: "user", authorId: "sample", sessionId: null, kind: "comment", questionId: "long", body: "그러면 이건가요?", createdAt: at(5) },
    ];
    await render(detail([long, withdrawn], comments));

    const withdrawnCard = container.querySelector<HTMLElement>('[data-question-card="withdrawn"]')!;
    expect(withdrawnCard.querySelector(".v3-card-question-title s")?.textContent).toBe("어느 안으로 할까요?");
    expect(withdrawnCard.querySelector(".v3-card-question-withdrawal")?.textContent).toBe("방향이 바뀌었습니다");
    expect(withdrawnCard.querySelector("[data-question-body]")?.closest("[hidden]")).not.toBeNull();
    await act(() => withdrawnCard.querySelector<HTMLButtonElement>("[data-question-original]")!.click());
    expect(withdrawnCard.querySelector("[data-question-body]")?.closest("[hidden]")).toBeNull();

    const longCard = container.querySelector<HTMLElement>('[data-question-card="long"]')!;
    expect([...longCard.querySelectorAll(".v3-card-question-thread-label span")].map(node => node.textContent)).toEqual(["되묻기", "보충 답", "되묻기"]);
    expect(longCard.querySelectorAll(".v3-card-question-thread time")).toHaveLength(3);
    expect(longCard.querySelector(".v3-card-question-waiting-chip")?.textContent).toBe("담당 답 기다림");
    expect(longCard.textContent).toContain("보충 답을 기다립니다");
    expect(longCard.querySelector(".v3-card-question-more")?.textContent).toBe("더 보기");
    await act(() => longCard.querySelector<HTMLButtonElement>(".v3-card-question-more")!.click());
    expect(longCard.querySelector(".v3-card-question-more")?.textContent).toBe("접기");
    expect(longCard.querySelector("[data-question-body]")?.classList.contains("v3-card-three-lines")).toBe(false);
  });

  it("항목 대상은 입력줄 앞 칩으로 보이고 카드 상세 도크에는 증거 띠가 없다", async () => {
    const item = {
      id: 4, title: "확인 항목 4", state: "doing" as const, result: null, evidence: [{ type: "image" as const, url: "/capture.png", label: "검수 화면", posterUrl: null, durationMs: null }],
      caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null,
      createdAt: card.createdAt, reportedAt: card.createdAt, display: "doing" as const,
    };
    const current = { ...card, items: [item] };
    await render({ ...detail([]), card: current });
    expect(container.querySelector('[data-testid="card-evidence-strip"]')).toBeNull();

    await act(() => container.querySelector<HTMLButtonElement>('[data-item-id="4"] .v3-card-check-item-target')!.click());
    const chip = container.querySelector<HTMLElement>("[data-card-input-target]")!;
    expect(chip.textContent).toContain("항목 4");
    expect(chip.textContent).toContain("확인 항목 4");
    await act(() => chip.querySelector<HTMLButtonElement>("button")!.click());
    expect(container.querySelector("[data-card-input-target]")).toBeNull();
  });
});

it("장 안 질문의 초상화와 라벨은 한 번씩 보인다", async () => {
  await render(detail([question({ id: "single" })]));
  const row = container.querySelector("[data-question-card]")!.closest("[data-card-entry]")!;
  expect(row.querySelectorAll(".v3-card-bubble-kind strong, .v3-card-question-card-kind")).toHaveLength(1);
  expect(row.querySelectorAll("img")).toHaveLength(1);
});

it("상세 갱신은 도크 초점을 유지하고 직접 펼칠 때만 장 머리로 옮긴다", async () => {
  await render(detail([]));
  await act(() => container.querySelector<HTMLButtonElement>("[data-card-instruct]")!.click());
  const input = container.querySelector("textarea")!;
  input.focus();
  await act(() => { useCardStore.setState({ details: { inherit: detail([], [{ id: "new", cardId: "inherit", authorKind: "user", authorId: "sample", sessionId: null, kind: "comment", body: "새 지시", createdAt: at(2) }]) } }); });
  const head = container.querySelector<HTMLButtonElement>("[data-chapter-head]")!;
  expect(head).toBeTruthy();
  expect(document.activeElement === input).toBe(true);
  await act(() => head.click());
  expect(document.activeElement).toBe(container.querySelector("[data-chapter-recollapse]"));
});
