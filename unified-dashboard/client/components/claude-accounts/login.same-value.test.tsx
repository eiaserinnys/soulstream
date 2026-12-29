/** @vitest-environment happy-dom */
import { act, Profiler } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentLoginSheet } from "./AgentLoginSheet";
import { ClaudeAuthLoginSheet } from "./ClaudeAuthLoginSheet";
import { advance, createDomView, enableReactAct } from "../../tests/dom_test_helpers";

let root: Root;
let host: HTMLDivElement;
let commits: number;
beforeEach(() => { vi.useFakeTimers(); enableReactAct(); ({ container: host, root } = createDomView()); commits = 0; });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

it("agent login keeps polling equal responses without redrawing and shows a change", async () => {
  let flow = { login_id: "login", provider: "codex", state: "requested", auth_url: null, user_code: null, expects_code: false, expires_at: null, error: null };
  const request = vi.fn(async () => Response.json(flow)) as unknown as typeof fetch;
  await act(async () => root.render(<Profiler id="agent" onRender={() => { commits++; }}><AgentLoginSheet nodeId="a" provider="codex" request={request} onClose={() => {}} onDone={() => {}} /></Profiler>));
  const before = commits;
  await advance(1000);
  await advance(1000);
  expect(request).toHaveBeenCalledTimes(3);
  expect(commits).toBe(before);
  flow = { ...flow, state: "done" };
  await advance(1000);
  expect(host.querySelector("[data-login-state]")?.getAttribute("data-login-state")).toBe("done");
});

it("Claude login keeps polling equal responses without redrawing and shows a change", async () => {
  let flow = { login_id: "login", state: "requested", auth_url: null, error: null } as any;
  const request = vi.fn(async () => Response.json(flow)) as unknown as typeof fetch;
  await act(async () => root.render(<Profiler id="claude" onRender={() => { commits++; }}><ClaudeAuthLoginSheet target={{ scope: "central" }} request={request} account={null} isAdditionalAccount={false} initialFlow={flow} onClose={() => {}} onComplete={async () => {}} onExistingAccount={() => {}} onRestart={async () => flow} /></Profiler>));
  const before = commits;
  await advance(1000);
  await advance(1000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(commits).toBe(before);
  flow = { ...flow, state: "verifying" };
  await advance(1000);
  expect(host.textContent).toContain("확인");
});
