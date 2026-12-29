/** @vitest-environment happy-dom */
import { act, useState } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardWorkspace } from "./CardWorkspace";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

vi.mock("./useCardSessionPages", async original => ({ ...await original<typeof import("./useCardSessionPages")>(), useCardSessionPages: () => ({ sessions: [], loading: false }) }));
vi.mock("@seosoyoung/soul-ui", async original => ({ ...await original<typeof import("@seosoyoung/soul-ui")>(), useAuth: () => ({ user: null }) }));

const card = (id: string, status: CardRow["status"], hour: number): CardRow => {
  const at = new Date(Date.now() - hour * 3_600_000).toISOString();
  return { id, folderId: "f", title: `카드 ${id}`, request: "", brief: "", status, blockedKind: null, version: 1, createdAt: at, updatedAt: at, statusChangedAt: at, nodeId: "node", assigneeSessionId: "owner", assigneeAgentId: "agent", modelPreset: "preset" } as CardRow;
};
const detailOf = (value: CardRow): CardDetail => ({ card: value, sessions: [], comments: [], questions: [], reports: [] });

let container: HTMLDivElement, root: Root;
let selected = "";
const onClose = vi.fn();
const onMarkSeen = vi.fn();

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  Object.defineProperty(window, "matchMedia", { configurable: true, value: (query: string) => ({ matches: query === "(min-width: 820px)", addEventListener() {}, removeEventListener() {} }) });
  window.localStorage.clear();
  useDashboardStore.setState({ drafts: {} });
  enableReactAct();
  ({ container, root } = createDomView());
  onClose.mockClear();
  onMarkSeen.mockClear();
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  useCardStore.getState().reset();
  vi.unstubAllGlobals();
});

function Desk({ first }: { first: string }) {
  const [cardId, setCardId] = useState(first);
  const byId = useCardStore(state => state.byId);
  selected = cardId;
  return <CardWorkspace cardId={cardId} folders={[]} onClose={onClose} onOpenSession={() => {}} mobileMode={false} mobileTab="today" activeSession={undefined} chatInputDisabled historyEnabled={false} sessionStreamActive={false} sessionConnectionStatus="disconnected" reconnectSession={() => {}} onAcknowledgedReview={() => {}}
    cardList={{ cards: Object.values(byId), unreadIds: new Set(), selectedCardId: cardId, onOpenCard: setCardId, onMarkSeen, onMarkAllSeen: () => {} }} />;
}

async function open(cards: CardRow[], first: string, questions: CardDetail["questions"] = []) {
  useCardStore.setState({
    byId: Object.fromEntries(cards.map(value => [value.id, value])),
    details: Object.fromEntries(cards.map(value => [value.id, { ...detailOf(value), questions: value.id === first ? questions : [] }])),
    loadCard: vi.fn(async (id: string) => detailOf(useCardStore.getState().byId[id]!)),
  });
  await act(async () => root.render(<Desk first={first} />));
}
const three = (status: CardRow["status"]) => [card("a", status, 1), card("b", status, 2), card("c", status, 3)];
const click = (element: Element) => act(async () => { (element as HTMLButtonElement).click(); });
const decideButton = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-testid="card-decide-bar"] button')].find(button => button.textContent?.trim() === label)!;
const currentRow = () => container.querySelector('.v3-card-rail-row[aria-current="true"]')?.getAttribute("data-card-id");
const archivedExpanded = () => container.querySelector('[data-rail-group="archived"] button[aria-expanded]')?.getAttribute("aria-expanded");
async function completeFromMenu(trigger: string) {
  await click(document.querySelector(`[data-testid="card-detail"] ${trigger}`)!);
  await click([...document.querySelectorAll('[data-card-status-picker] button')].find(button => button.textContent?.trim() === "완료")!);
}

function expectMovedTo(next: string) {
  expect(selected).toBe(next);
  expect(currentRow()).toBe(next);
  expect(useCardStore.getState().byId.b!.status).toBe("done");
  expect(archivedExpanded()).toBe("false");
  expect(onMarkSeen).toHaveBeenCalledWith("b");
  expect(document.querySelector("[data-card-status-picker]")).toBeNull();
}

it("결정 줄 완료를 누르면 곧바로 다음 카드를 고르고 보관 묶음을 펼치지 않는다", async () => {
  await open(three("review"), "b");
  await click(decideButton("완료"));
  expectMovedTo("c");
});

it.each([
  ["더보기 메뉴", '[aria-label="상태 변경 메뉴"]'],
  ["상태 칩", ".v3-postit-status-trigger"],
])("실행 중 카드를 %s에서 완료해도 같다", async (_name, trigger) => {
  await open(three("running"), "b");
  await completeFromMenu(trigger);
  expectMovedTo("c");
});

it("하나뿐인 카드를 완료하면 작업대를 닫는다", async () => {
  await open([card("b", "review", 1)], "b");
  await click(decideButton("완료"));
  expect(onClose).toHaveBeenCalledOnce();
});

it("결정 줄 보류는 곧바로 옮기지 않는다", async () => {
  await open(three("review"), "b");
  await click(decideButton("보류"));
  expect(useCardStore.getState().byId.b!.status).toBe("on_hold");
  expect(selected).toBe("b");
  expect(onClose).not.toHaveBeenCalled();
});

it.each([1, 2])("answers a choice with %i open questions on the current card", async count => {
  const cards = three("blocked").map(value => ({ ...value, blockedKind: "question" as const }));
  const question = { id: "q1", text: "첫 질문", options: ["파랑"], answer: null, askedAt: cards[1]!.createdAt, answeredAt: null };
  const mutate = vi.fn().mockResolvedValue(undefined);
  useCardStore.setState({ mutate });
  await open(cards, "b", [question, { ...question, id: "q2", text: "둘째 질문" }].slice(0, count));
  await click(decideButton("파랑"));
  expect(mutate).toHaveBeenCalledWith("b", "/questions/q1/answer", expect.objectContaining({ option: "파랑" }), "POST", expect.any(Function));
  expect(selected).toBe(count === 2 ? "b" : "c");
});
