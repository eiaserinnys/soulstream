/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CardTimeline } from "./CardTimeline";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";

it("opens a one-button session row and expands grouped work", async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const card = { id: "c", title: "제목", request: "요청", createdAt: "2026-01-01T00:00:00Z", assigneeSessionId: "owner", items: [] } as unknown as CardRow;
 const session = { sessionId: "owner", agentId: "a", agentName: "담당자", nodeId: "node", modelLabel: "모델", status: "running", lastActivity: { kind: "text", text: "작업 중", at: card.createdAt }, createdAt: card.createdAt };
 const detail = { card, sessions: [session], reports: [], questions: [], comments: [{ id: "comment", body: "안녕하세요", authorKind: "user", kind: "comment", createdAt: "2026-01-01T00:03:00Z" }], nowHistory: [{ id: "m1", text: "중간 하나", at: "2026-01-01T00:01:00Z" }, { id: "m2", text: "중간 둘", at: "2026-01-01T00:02:00Z" }] } as unknown as CardDetail;
 const host = document.createElement("div"); document.body.append(host); const root = createRoot(host); const open = vi.fn();
 await act(() => root.render(<CardTimeline card={card} detail={detail} portraitUrl={null} onOpenSessionById={open}/>));
 const row = host.querySelector<HTMLButtonElement>('[data-session-line="owner"]')!;
 expect(row.tagName).toBe("BUTTON");
 for (const text of ["담당자", "node", "모델", "실행 중", "작업 중"]) expect(row.textContent).toContain(text);
 await act(() => row.click()); expect(open).toHaveBeenCalledWith("owner");
 expect(host.querySelector('[data-card-entry="커멘트"] .v3-card-bubble-kind strong')).toBeNull();
 expect(host.textContent).not.toMatch(/경과 \d+건/);
 const toggle = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("중간 작업 2건"))!;
 expect(toggle.getAttribute("aria-expanded")).toBe("false");
 await act(() => toggle.click()); expect(host.textContent).toContain("중간 하나");
 await act(() => root.unmount()); host.remove();
});
