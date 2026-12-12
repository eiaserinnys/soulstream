import { afterEach, expect, it, vi } from "vitest";
import { selectCardNowHistory, useCardStore } from "./card-store";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./card-api", async original => ({ ...await original<typeof import("./card-api")>(), cardRequest: request }));
const entry = (id: string) => ({ id, text: id, turn: "agent", ask: null, at: id });
afterEach(() => { useCardStore.getState().reset(); vi.clearAllMocks(); });

it("앞선 이력을 재조회 뒤에도 중복 없이 유지하고 실패 시 받은 기록을 보존한다", async () => {
  let latest = [entry("3"), entry("4")];
  let fail = false;
  request.mockImplementation(async (path: string) => {
    if (path.includes("/now-history")) {
      if (fail) throw new Error("offline");
      return { items: [entry("1"), entry("2"), entry("3")], nextCursor: "older" };
    }
    if (path.endsWith("/progress")) return { cardId: "card-a", sessionIds: [], bundles: [] };
    return { card: { id: "card-a", version: 1, folderId: "folder-a" }, reports: [], questions: [], sessions: [], nowHistory: latest, nowHistoryTotal: 5, nowHistoryCursor: "cursor" };
  });
  await useCardStore.getState().loadCard("card-a");
  await useCardStore.getState().loadOlderNowHistory("card-a");
  latest = [entry("4"), entry("5")];
  await useCardStore.getState().loadCard("card-a");
  expect(selectCardNowHistory(useCardStore.getState(), "card-a").map(item => item.id)).toEqual(["1", "2", "3", "4", "5"]);
  fail = true;
  await useCardStore.getState().loadOlderNowHistory("card-a");
  expect(useCardStore.getState().olderNowHistory["card-a"].status).toBe("error");
  expect(selectCardNowHistory(useCardStore.getState(), "card-a").map(item => item.id)).toEqual(["1", "2", "3", "4", "5"]);
});

it("같은 카드 요청은 한 번만 보내고 초기화 전 응답을 버린다", async () => {
  let resolvePage!: (value: unknown) => void;
  request.mockImplementation((path: string) => {
    if (path.includes("/now-history")) return new Promise(resolve => { resolvePage = resolve; });
    if (path.endsWith("/progress")) return Promise.resolve({ cardId: "card-a", sessionIds: [], bundles: [] });
    return Promise.resolve({ card: { id: "card-a", version: 1, folderId: "folder-a" }, reports: [], questions: [], sessions: [], nowHistory: [entry("3")], nowHistoryCursor: "cursor" });
  });
  await useCardStore.getState().loadCard("card-a");
  const pending = useCardStore.getState().loadOlderNowHistory("card-a");
  await useCardStore.getState().loadOlderNowHistory("card-a");
  expect(request.mock.calls.filter(([path]) => path.includes("/now-history"))).toHaveLength(1);
  useCardStore.getState().reset();
  resolvePage({ items: [entry("1")], nextCursor: null });
  await pending;
  expect(useCardStore.getState().olderNowHistory).toEqual({});
});
