/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { UnifiedCardRail } from "./UnifiedCardRail";
import { reviewCard, reviewSession } from "./components-review-fixtures";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => { act(() => root.render(null)); localStorage.clear(); });

it("shows row details and exceptions and clears unread on open or mark all", () => {
  const cards = [
    { ...reviewCard, id: "a", number: 42, status: "running" as const, title: "긴 제목", assigneeSessionId: "owner", assigneeAgent: { agentId: "a", nodeId: "node", agentName: "agent", portraitUrl: null, modelPreset: null, modelLabel: "model" }, now: { text: "진행", turn: "user" as const, ask: "질문", updatedAt: "2026-01-01", sessionId: "owner" } },
    { ...reviewCard, id: "b", status: "running" as const, title: "세션 없음" },
  ];
  const sessions = [{ ...reviewSession, agentSessionId: "owner", cardId: "a", status: "running" as const }, { ...reviewSession, agentSessionId: "child", cardId: "a", status: "running" as const }];
  const onOpenCard = vi.fn(), onSeen = vi.fn(), onMarkAllSeen = vi.fn();
  const render = (unreadIds: ReadonlySet<string>) => root.render(<UnifiedCardRail cards={cards} sessions={sessions} unreadIds={unreadIds} onOpenCard={onOpenCard} onSeen={onSeen} onMarkAllSeen={onMarkAllSeen}/>);
  act(() => render(new Set(["a", "b"])));
  const row = host.querySelector('[data-card-id="a"]')!;
  expect(row.textContent).toContain("#42"); expect(row.textContent).toContain("긴 제목"); expect(row.textContent).toContain("질문");
  expect(row.textContent).toContain("node"); expect(row.textContent).toContain("model"); expect(row.textContent).toContain("1");
  expect(host.querySelector('[data-card-id="b"]')?.textContent).toContain("활성 세션 없음");
  expect(row.querySelector('[data-unread]')).not.toBeNull();
  act(() => (row as HTMLElement).click()); expect(onSeen).toHaveBeenCalledWith("a"); expect(onOpenCard).toHaveBeenCalledWith("a");
  act(() => render(new Set(["b"]))); expect(host.querySelector('[data-card-id="a"] [data-unread]')).toBeNull();
  act(() => (host.querySelector('[aria-label="모두 읽음"]') as HTMLElement).click()); expect(onMarkAllSeen).toHaveBeenCalledOnce();
  act(() => render(new Set())); expect(host.querySelector('[data-unread]')).toBeNull();
});


it("shows the cancelled dependency when a queued card has no current text", () => {
  const card = { ...reviewCard, id: "waiting", status: "queued" as const, now: null,
    dependsOn: [{ id: "ahead", number: 12, title: "선행", status: "cancelled" as const, archived: false, met: false }] };
  act(() => root.render(<UnifiedCardRail cards={[card]} unreadIds={new Set()} onOpenCard={()=>{}} onSeen={()=>{}} onMarkAllSeen={()=>{}}/>));
  const notice = host.querySelector('[data-card-id="waiting"] .v3-card-rail-now');
  expect(notice?.textContent).toBe("선행 취소됨 #12");
  expect(notice?.classList.contains("is-warning")).toBe(true);
});
