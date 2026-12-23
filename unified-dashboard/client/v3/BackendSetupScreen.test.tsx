/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setI18n } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { click, createDomView, enableReactAct, typeInto, advance } from "../tests/dom_test_helpers";
import { BackendSetupGate } from "./BackendSetupScreen";

enableReactAct();
let view: ReturnType<typeof createDomView>;
const session = vi.fn(() => <div>Dashboard</div>);
const button = (label: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll("button")).find(el => el.textContent?.trim() === label)!;
const row = (id: string) => document.querySelector('[data-provider-id="' + id + '"]')!;
let pending = false;
let accounts: string[];
let enabled: boolean;
let requests: string[];
beforeEach(() => {
  setI18n(createI18n("en"));
  accounts = [];
  enabled = pending = false;
  requests = [];
  session.mockClear();
  view = createDomView();
  vi.stubGlobal("fetch", async (path: string, options?: RequestInit) => {
    requests.push(path);
    if (path.endsWith("/backend-setup")) return Response.json({
      show: !accounts.length && !pending, pending, nodes: [{ name: "desk", system: "linux", sandbox: true, backends: [
        { id: "claude", state: accounts.length ? "connected" : "not_connected", accounts },
        { id: "codex", state: "not_connected", accounts: [] },
        { id: "antigravity", state: enabled ? "not_connected" : "terms_required", accounts: [] },
      ] }],
    });
    if (path.endsWith("/claude-auth/logins")) {
      accounts.push("user" + accounts.length + "@example.test");
      return Response.json({ state: "done" });
    }
    if (path.endsWith("/antigravity-backend")) {
      if (options?.method === "PUT") enabled = true;
      return Response.json({ version: 1, value: { enabled } });
    }
    if (path.endsWith("/antigravity")) return Response.json({ code: "cli_not_installed" }, { status: 409 });
    if (path.endsWith("/codex")) return Response.json({ state: "failed", provider: "codex", error: { code: "timeout" } });
    return Response.json({});
  });
});
afterEach(async () => { await view.dispose(); vi.unstubAllGlobals(); vi.useRealTimers(); });
function start() {
  const Dashboard = session;
  return view.render(<BackendSetupGate><Dashboard /></BackendSetupGate>);
}
it("waits for usage and keeps setup mounted after two successful logins until Continue", async () => {
  vi.useFakeTimers();
  pending = true;
  await start();
  expect(document.body.textContent).toContain("Checking AI");
  pending = false;
  await advance(2000);
  expect(button("Continue").disabled).toBe(true);
  await click(button("Connect", row("claude")));
  expect(row("claude").textContent).toContain("user0@example.test");
  expect(button("Continue").disabled).toBe(false);
  await click(button("Add account"));
  expect(row("claude").textContent).toContain("2 accounts · user0@example.test and 1 more");
  expect(session).not.toHaveBeenCalled();
  await click(button("Continue"));
  expect(session).toHaveBeenCalled();
});
it("saves Skip before mounting the dashboard", async () => {
  await start();
  expect(session).not.toHaveBeenCalled();
  await click(button("Skip for now"));
  expect(requests.at(-1)).toBe("/api/backend-setup/skip");
  expect(session).toHaveBeenCalled();
});
it("keeps retry and cancel local to the failed sign-in", async () => {
  await start();
  await click(button("Connect", row("codex")));
  expect(row("codex").textContent).toContain("timed out");
  await click(button("Retry"));
  expect(requests.filter(path => path.endsWith("/codex"))).toHaveLength(2);
  await click(button("Connect", row("claude")));
  expect(button("Add account")).toBeTruthy();
  await click(button("Cancel", row("codex")));
  expect(button("Connect", row("codex"))).toBeTruthy();
});
it("opens Google sign-in after consent and only then explains a missing CLI", async () => {
  await start();
  expect(document.body.textContent).not.toContain("CLI");
  await click(button("Enable & connect"));
  await typeInto(document.querySelector("input")!, "I acknowledge");
  await click(button("Turn on"));
  expect(requests.slice(-3)).toEqual(["/api/usage/refresh", "/api/backend-setup", "/api/nodes/desk/agent-logins/antigravity"]);
  expect(row("antigravity").textContent).toContain("curl -fsSL https://antigravity.google/cli/install.sh | bash");
  expect(button("Copy")).toBeTruthy();
  expect(button("Retry")).toBeTruthy();
});
