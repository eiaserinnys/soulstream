/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatMessageItem } from "@seosoyoung/soul-ui/components/chat/ChatMessageItem";
import type { ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import { DashboardInternalLinks } from "./DashboardInternalLinks";
import { InternalLinkViewers } from "./InternalLinkViewers";

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => ({
 ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
 useAuth: () => ({ refreshAuthStatus: async () => {} }),
}));
vi.mock("./use-v3-notifications", () => ({ useV3Notifications: () => ({ toast: null, notify: vi.fn() }) }));

const message = {
 id: "doc-links", role: "assistant", treeNodeId: "doc-links", treeNodeType: "assistant_message",
 content: "[파일 주소](file:///home/eias/x/b.md) [절대 경로](/home/eias/x/a.md) [첨부 경로](/api/attachments/files?nodeId=n&path=/p/a.md) [바깥](https://example.com/a.md)",
} as ChatMessage;

function textResponse(text: string, init?: RequestInit) {
 const bytes = new TextEncoder().encode(text);
 const [, from, to] = /bytes=(\d+)-(\d+)/.exec((init!.headers as Record<string, string>).Range!)!;
 const part = bytes.slice(Number(from), Number(to) + 1);
 return new Response(part, { status: 206, headers: { "content-length": String(part.length), "content-range": `bytes ${from}-${to}/${bytes.length}` } });
}

let host: HTMLDivElement, root: Root;
const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => textResponse("# 열린 문서", init));
beforeEach(async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.stubGlobal("fetch", fetchMock);
 host = document.createElement("div"); document.body.append(host); root = createRoot(host);
 await act(() => root.render(<DashboardInternalLinks><InternalLinkViewers/><ChatMessageItem msg={message} sessionId="S"/></DashboardInternalLinks>));
});
afterEach(async () => { await act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); fetchMock.mockClear(); });

const anchor = (label: string) => [...host.querySelectorAll("a")].find(link => link.textContent === label)!;

it.each([
 ["파일 주소", "/api/sessions/S/workspace/file?path=%2Fhome%2Feias%2Fx%2Fb.md"],
 ["절대 경로", "/api/sessions/S/workspace/file?path=%2Fhome%2Feias%2Fx%2Fa.md"],
 ["첨부 경로", "/api/attachments/files?nodeId=n&path=%2Fp%2Fa.md&context_type=session&context_id=S"],
])("opens the %s link in the viewer and returns focus after Escape", async (label, url) => {
 const open = vi.spyOn(window, "open").mockReturnValue(null);
 const link = anchor(label);
 link.focus();
 await act(async () => { link.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
 await vi.waitFor(() => expect(document.querySelector('[role="dialog"] h1')?.textContent).toBe("열린 문서"));
 expect(String(fetchMock.mock.calls[0]![0])).toBe(url);
 expect(open).not.toHaveBeenCalled();
 await act(() => document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
 await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
 await vi.waitFor(() => expect(document.activeElement).toBe(link));
});

it("leaves an outside address to the browser", async () => {
 const link = anchor("바깥");
 let prevented: boolean | undefined;
 const record = (event: Event) => { prevented = event.defaultPrevented; event.preventDefault(); };
 window.addEventListener("click", record);
 await act(() => link.click());
 window.removeEventListener("click", record);
 expect(prevented).toBe(false);
 expect(link.getAttribute("href")).toBe("https://example.com/a.md");
 expect(link.getAttribute("target")).toBe("_blank");
 expect(document.querySelector('[role="dialog"]')).toBeNull();
});
