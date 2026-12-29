/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConnectedAppsTab } from "./ConnectedAppsTab";

let root: Root;
const endpoint = "/api/oauth/connected-apps";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("CSS", { supports: () => false });
  vi.stubGlobal("PointerEvent", MouseEvent);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("shows guidance when there are no connections", async () => {
  const request = vi.fn(async () => Response.json({ apps: [] }));
  await act(async () => root.render(<ConnectedAppsTab request={request} />));
  expect(document.body.textContent).toContain("연결된 앱이 없습니다");
  expect(document.querySelector("a")?.hash).toBe("#connected-apps");
});

it("requires confirmation and disconnects the selected sign-in only", async () => {
  const app = { name: "MCP client", connectedAt: "2026-01-01T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" };
  const request = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) =>
    options?.method === "DELETE" ? new Response(null, { status: 204 }) :
      Response.json({ apps: [{ ...app, id: "laptop" }, { ...app, id: "desktop" }] }),
  );
  await act(async () => root.render(<ConnectedAppsTab request={request} />));
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="MCP client 연결 끊기"]')];
  expect(buttons()).toHaveLength(2);
  await act(async () => buttons()[0]!.click());
  expect(request).toHaveBeenCalledTimes(1);
  const dialog = document.querySelector('[role="dialog"][data-open]')!;
  expect(dialog.textContent).toContain("이 연결을 끊을까요?");
  const confirm = Array.from(dialog.querySelectorAll("button")).find(button => button.textContent === "연결 끊기")!;
  await act(async () => confirm.click());
  expect(request).toHaveBeenLastCalledWith(endpoint + "/laptop", { method: "DELETE" });
  expect(buttons()).toHaveLength(1);
});
