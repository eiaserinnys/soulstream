/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardTimeline } from "./CardTimeline";
import { DashboardInternalLinks } from "./DashboardInternalLinks";
import { InternalLinkViewers } from "./InternalLinkViewers";

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => ({
 ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
 useAuth: () => ({ refreshAuthStatus: async () => {} }),
}));
vi.mock("./use-v3-notifications", () => ({ useV3Notifications: () => ({ toast: null, notify: vi.fn() }) }));

const FILE = "/home/eias/workspace/.local/artifacts/x/script_v3.md";
const card = { id: "c", title: "제목", request: "요청", createdAt: "2026-01-01T00:00:00Z", assigneeSessionId: "owner", attachments: [], items: [] } as unknown as CardRow;
const milestone = { id: "m", text: "시작", at: "2026-01-01T00:01:00Z" };
const entry = { sessionId: "S", eventId: 1, startedAt: milestone.at, at: "2026-01-01T00:02:00Z", text: `[script_v3.md](file://${FILE})`, truncated: false };
const detail = {
 card, sessions: [], reports: [], questions: [], nowHistory: [milestone],
 comments: [{ id: "comment", cardId: "c", authorKind: "agent", authorId: "a", sessionId: null, kind: "comment", body: "[a.md](docs/a.md#L3)", createdAt: "2026-01-01T00:00:30Z" }],
 progress: { cardId: "c", sessionIds: ["S"], bundles: [{ milestone, entries: [entry] }] },
} as unknown as CardDetail;

function textResponse(text: string, init?: RequestInit) {
 const bytes = new TextEncoder().encode(text);
 const [, from, to] = /bytes=(\d+)-(\d+)/.exec((init!.headers as Record<string, string>).Range!)!;
 const part = bytes.slice(Number(from), Number(to) + 1);
 return new Response(part, { status: 206, headers: { "content-length": String(part.length), "content-range": `bytes ${from}-${to}/${bytes.length}` } });
}

let host: HTMLDivElement, root: Root;
const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.stubGlobal("fetch", fetchMock);
 host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); fetchMock.mockReset(); });

async function renderTimeline() {
 await act(() => root.render(<DashboardInternalLinks><InternalLinkViewers/><CardTimeline card={card} detail={detail} portraitUrl={null}/></DashboardInternalLinks>));
}
async function press(label: string) {
 const link = [...host.querySelectorAll("a")].find(anchor => anchor.textContent === label)!;
 link.focus();
 await act(async () => { link.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
}

it("opens a progress file link in the viewer using the session that wrote it", async () => {
 fetchMock.mockImplementation(async (_input, init) => textResponse("# 대본 v3\n\n본문", init));
 const open = vi.spyOn(window, "open").mockReturnValue(null);
 await renderTimeline();
 await press("script_v3.md");
 await vi.waitFor(() => expect(document.querySelector('[role="dialog"] h1')?.textContent).toBe("대본 v3"));
 expect(String(fetchMock.mock.calls[0]![0])).toBe(`/api/sessions/S/workspace/file?path=${encodeURIComponent(FILE)}`);
 expect(open).not.toHaveBeenCalled();
});

it("reads a comment without a session from the assignee and keeps a refusal inside the viewer", async () => {
 fetchMock.mockImplementation(async () => new Response(null, { status: 403 }));
 const open = vi.spyOn(window, "open").mockReturnValue(null);
 await renderTimeline();
 await press("a.md");
 await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("첨부를 읽을 수 없습니다."));
 expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/sessions/owner/workspace/file?path=docs%2Fa.md");
 expect(open).not.toHaveBeenCalled();
});
