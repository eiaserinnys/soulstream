import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sortCardsInStatus } from "./card-order";
import { useCardStore } from "./card-store";
import type { CardRow } from "./card-types";

const toast = vi.hoisted(() => vi.fn());
vi.mock("../components/ui/toast", () => ({ toastManager: { add: toast } }));

const row = (id: string, patch: Partial<CardRow> = {}) => ({
  id, version: 3, folderId: "folder", status: "todo", title: id, request: "", brief: "", color: "yellow",
  archived: false, updatedAt: "2026-01-01T00:00:00.000Z", ...patch,
}) as CardRow;

let requests: { method: string; url: string; body?: Record<string, unknown> }[];

function serve(respond: (body: Record<string, unknown>) => { status?: number; card?: Partial<CardRow> }) {
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method: init.method ?? "GET", url: String(url), body });
    return new Promise<Response>(resolve => setTimeout(() => {
      const { status = 200, card } = respond(body ?? {});
      const cardId = String(url).split("/")[3]!;
      resolve(new Response(JSON.stringify(status === 200
        ? { card: { ...useCardStore.getState().byId[cardId], version: 4, ...card } }
        : { detail: { error: { code: "INVALID_CARD_REQUEST", message: "refused" } } }), { status }));
    }, 250));
  }));
}

const reads = () => requests.filter(request => request.method === "GET");

beforeEach(() => { requests = []; toast.mockReset(); vi.useFakeTimers(); });
afterEach(() => { useCardStore.getState().reset(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ["status", "/status", "POST", { status: "queued", expectedVersion: 3 }, { status: "queued" }],
  ["color", "", "PATCH", { color: "blue", expectedVersion: 3 }, { color: "blue" }],
  ["snooze", "", "PATCH", { snoozedUntil: "2026-02-01T00:00:00.000Z" }, { snoozedUntil: "2026-02-01T00:00:00.000Z" }],
] as const)("shows a %s change before the server answers and reads nothing", async (_name, suffix, method, body, expected) => {
  useCardStore.getState().putCards([row("a")]);
  serve(() => ({ card: expected as Partial<CardRow> }));

  const saved = useCardStore.getState().mutate("a", suffix, body, method);

  expect(useCardStore.getState().byId.a).toMatchObject(expected);
  await vi.advanceTimersByTimeAsync(250);
  await saved;
  expect(useCardStore.getState().byId.a).toMatchObject({ ...expected, version: 4 });
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body).not.toHaveProperty("expectedVersion");
  expect(reads()).toHaveLength(0);
});

it("reorders the queue at once and sends the version it read", async () => {
  useCardStore.getState().putCards([
    row("a", { status: "queued", queuePositionKey: "a0" }),
    row("b", { status: "queued", queuePositionKey: "a1" }),
    row("c", { status: "queued", queuePositionKey: "a2" }),
  ]);
  serve(() => ({}));
  const order = () => sortCardsInStatus(Object.values(useCardStore.getState().byId)).map(card => card.id);

  const saved = useCardStore.getState().mutate("c", "/queue-position", { afterCardId: "a" });

  expect(order()).toEqual(["a", "c", "b"]);
  await vi.advanceTimersByTimeAsync(250);
  await saved;
  expect(requests[0]!.body).toMatchObject({ afterCardId: "a", expectedVersion: 3 });
  expect(reads()).toHaveLength(0);
});

it("rolls back only the refused change and keeps another writer's update", async () => {
  useCardStore.getState().putCards([row("a")]);
  serve(() => ({ status: 422 }));

  const saved = useCardStore.getState().mutate("a", "/status", { status: "queued" }).catch(error => error);
  await vi.advanceTimersByTimeAsync(100);
  await useCardStore.getState().handleCardUpdated({
    cardId: "a", folderId: "folder", version: 4, changeScopes: ["summary"],
    card: { ...row("a"), version: 4, title: "renamed elsewhere" },
  });
  expect(useCardStore.getState().byId.a).toMatchObject({ status: "queued", title: "renamed elsewhere" });

  await vi.advanceTimersByTimeAsync(150);

  expect(await saved).toBeInstanceOf(Error);
  expect(useCardStore.getState().byId.a).toMatchObject({ status: "todo", title: "renamed elsewhere", version: 4 });
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  expect(reads()).toHaveLength(0);
});
