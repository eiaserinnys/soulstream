import { afterEach, expect, it, vi } from "vitest";
import { useCardStore } from "./card-store";
import type { CardDetail } from "./card-types";

const session = (sessionId: string, callerSessionId: string | null) => ({ sessionId, callerSessionId, status: "idle", nodeId: "node", agentId: "agent", cardId: "c", createdAt: "", updatedAt: "" });
afterEach(() => { useCardStore.getState().reset(); vi.restoreAllMocks(); vi.useRealTimers(); });
it("updates a descendant absent from the catalog and coalesces new child refreshes", async () => {
 vi.useFakeTimers();
 const detail = { card: { id: "c", version: 1 }, sessions: [session("owner", null)], descendantSessions: [session("child", "owner")], reports: [], questions: [] } as unknown as CardDetail;
 useCardStore.setState({ details: { c: detail } });
 useCardStore.getState().watchCard("c");
 useCardStore.getState().handleSessionUpdated({ type: "session_updated", agent_session_id: "child", status: "running", last_activity: { text: "작업 중", kind: "text", at: "2026-01-01T00:00:00Z" } } as never);
 expect(useCardStore.getState().details.c.descendantSessions?.[0]).toMatchObject({ status: "running", lastActivity: { text: "작업 중" } });
 const updated = useCardStore.getState().details.c;
 useCardStore.getState().handleSessionUpdated({ type: "session_updated", agent_session_id: "child", status: "running", last_activity: { text: "작업 중", kind: "text", at: "2026-01-01T00:00:00Z" } } as never);
 expect(useCardStore.getState().details.c).toBe(updated);
 const load = vi.fn().mockResolvedValue(detail);
 useCardStore.setState({ loadCard: load });
 const event = { type: "session_created", session: { agent_session_id: "new", caller_session_id: "child" } } as never;
 useCardStore.getState().handleSessionCreated(event);
 useCardStore.getState().handleSessionCreated(event);
 await vi.runAllTimersAsync();
 expect(load).toHaveBeenCalledTimes(1);
 expect(load).toHaveBeenCalledWith("c");
});
