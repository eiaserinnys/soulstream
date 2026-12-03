/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardDetailPane } from "./CardDetailPane";

vi.mock("./useCardSessionPages", async original => ({ ...await original<typeof import("./useCardSessionPages")>(), useCardSessionPages: () => ({ sessions: [], loading: false }) }));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList", () => ({ CardSessionVirtualList: () => null }));
vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: null }), useSessionListProvider: () => ({ sessions: [], loading: false }),
}));

const at = "2026-10-01T00:00:00Z";
const base = { id: "snooze", folderId: "f", number: 7, title: "미루기 카드", request: "요청", brief: "", status: "review", blockedKind: null, version: 3,
  attachments: [], createdAt: at, updatedAt: at, nodeId: "node", assigneeKind: "session", assigneeSessionId: "owner", assigneeAgentId: "roselin", modelPreset: "sol" } as unknown as CardRow;

let container: HTMLDivElement, root: Root;
let current: CardRow;
let patches: Array<Record<string, unknown>>;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const detail = (): CardDetail => ({ card: current, sessions: [], comments: [], questions: [], reports: [], notes: [], nowHistory: [] });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  useDashboardStore.setState({ drafts: {} });
  useCardStore.getState().reset();
  patches = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/cards/snooze") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { snoozedUntil: string | null };
      patches.push(body);
      current = { ...current, snoozedUntil: body.snoozedUntil, version: current.version + 1 };
      return json({ card: current });
    }
    if (url.endsWith("/api/cards/snooze")) return json(detail());
    return json({ cardId: "snooze", sessionIds: [], bundles: [] });
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(() => root.unmount()); container.remove(); useCardStore.getState().reset(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const render = async (patch: Partial<CardRow> = {}) => {
  current = { ...base, ...patch };
  useCardStore.setState({ byId: { snooze: current }, details: { snooze: detail() } });
  await act(() => root.render(<CardDetailPane cardId="snooze" folders={[]} onClose={() => {}} onOpenSession={() => {}} />));
  await settle();
};
const bar = () => container.querySelector<HTMLElement>('[data-testid="card-decide-bar"]')!;
const barButton = (name: string) => [...bar().querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === name);

it("snoozes a review card for an hour from the decide bar menu", async () => {
  await render();
  await act(async () => { barButton("미루기")!.click(); });
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === "1시간 뒤")!;
  const before = Date.now();
  await act(async () => { option.click(); });
  await settle();
  expect(patches).toHaveLength(1);
  expect(patches[0]).toEqual({ snoozedUntil: expect.any(String), expectedVersion: 3, idempotencyKey: expect.any(String) });
  const until = Date.parse(patches[0]!.snoozedUntil as string);
  expect(until).toBeGreaterThanOrEqual(before + 3_600_000 - 5_000);
  expect(until).toBeLessThanOrEqual(Date.now() + 3_600_000);
  expect(bar().textContent).toContain("미뤄 둠");
  expect(barButton("미루기 해제")).toBeDefined();
});

it("shows the snoozed row for a future return time and releases it with a null patch", async () => {
  await render({ snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });
  expect(bar().textContent).toContain("미뤄 둠");
  expect(barButton("미루기")).toBeUndefined();
  await act(async () => { barButton("미루기 해제")!.click(); });
  await settle();
  expect(patches).toEqual([{ snoozedUntil: null, expectedVersion: 3, idempotencyKey: expect.any(String) }]);
  expect(bar().textContent).not.toContain("미뤄 둠");
  expect(barButton("미루기")).toBeDefined();
});

it("offers no snooze on a running card", async () => {
  await render({ status: "running" });
  expect(barButton("보류")).toBeDefined();
  expect(barButton("미루기")).toBeUndefined();
});
