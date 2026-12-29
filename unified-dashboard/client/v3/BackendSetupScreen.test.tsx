/** @vitest-environment happy-dom */
import { act } from "react";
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

function successfulLogin(id: string, refresh: () => Promise<Response>) {
  let signedIn = false;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/backend-setup") return Response.json({
      show: !signedIn, pending: false, nodes: [{ name: "desk", system: "linux", sandbox: true,
        backends: ["claude", "codex", "antigravity"].map(provider => ({
          id: provider, state: signedIn && id === provider ? "connected" : "not_connected",
          accounts: signedIn && id === "claude" && provider === id ? ["user@example.test"] : [],
        })) }],
    });
    if (path === "/api/usage/refresh") return refresh();
    if (path.endsWith("/claude-auth/logins")) return Response.json({ state: "url_ready", login_id: "fake" });
    signedIn = true;
    return Response.json({ provider: id, login_id: "fake", state: "done" });
  });
}

async function signIn(id: string) {
  await start();
  await click(button("Connect", row(id)));
  if (id === "claude") {
    await typeInto(row(id).querySelector("input")!, "fake-code");
    await click(button("Confirm", row(id)));
  }
}

for (const [id, label] of [["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Antigravity"]] as const) {
  it(`blocks a second ${label} login while refreshing usage`, async () => {
    let finish!: (response: Response) => void;
    successfulLogin(id, () => new Promise(resolve => { finish = resolve; }));
    await signIn(id);
    expect(row(id).textContent).toContain(`Checking ${label} usage…`);
    expect(row(id).textContent).not.toContain("Not connected");
    expect(button("Connect", row(id))).toBeUndefined();
    expect(button("Connect", row(id === "claude" ? "codex" : "claude")).disabled).toBe(false);
    await act(async () => finish(Response.json({})));
    expect(row(id).textContent).toContain("Connected");
    expect(button("Continue").disabled).toBe(false);
  });

  it(`restores keyboard focus after ${label} sign-in`, async () => {
    successfulLogin(id, async () => Response.json({}));
    await signIn(id);
    expect(document.activeElement === button(id === "claude" ? "Add account" : "Continue")).toBe(true);
  });
}

it("leaves checking after refresh failure and retries usage without another sign-in", async () => {
  let finish!: (response: Response) => void;
  const refresh = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({}));
  successfulLogin("codex", refresh);
  await signIn("codex");
  expect(row("codex").textContent).toContain("Checking Codex usage…");
  await act(async () => finish(new Response(null, { status: 503 })));
  expect(row("codex").textContent).not.toContain("Checking");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Load error");
  await click(button("Retry"));
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(row("codex").textContent).toContain("Connected");
});

it("focuses Retry when Claude reports a missing CLI", async () => {
  await start();
  vi.stubGlobal("fetch", async () => Response.json({ code: "cli_not_installed" }, { status: 409 }));
  await click(button("Connect", row("claude")));
  expect(document.activeElement === button("Retry", row("claude"))).toBe(true);
});

it.each([true, false])("shows the default role pointer only to Admins (%s)", async isAdmin => {
  await view.render(<BackendSetupGate isAdmin={isAdmin}>Dashboard</BackendSetupGate>);
  expect(view.container.textContent?.split("New members assigned the Default users role").length).toBe(isAdmin ? 2 : 1);
  expect(view.container.querySelector("select, [role=combobox], [role=radiogroup]")).toBeNull();
  expect([...view.container.querySelectorAll("button")].some(b => b.textContent?.includes("role"))).toBe(false);
});

it.each([true, false])("names roles before the Codex code appears and keeps refusal visible (%s)", async isAdmin => {
  const original = fetch;
  const refreshAuthStatus = vi.fn(async () => {});
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.includes("/account-roles")) return Response.json({ claude: ["Default users"], accounts: [
      { backend: "codex", key: "node:desk", allowedByBackend: ["Research"], allowed: ["Research", "Specific"], denied: [] },
    ] });
    if (path.endsWith("/codex")) return Response.json({ code: "BACKEND_SETUP_DENIED" }, { status: 403 });
    if (path.endsWith("/claude-auth/logins")) return Response.json({ state: "url_ready", login_id: "mock" });
    return original(path);
  });
  await view.render(<BackendSetupGate isAdmin={isAdmin} refreshAuthStatus={refreshAuthStatus}>Dashboard</BackendSetupGate>);
  await click(button("Connect", row("claude")));
  expect(row("claude").textContent).toContain("Default users will be able to use the new Claude account.");
  await click(button("Connect", row("codex")));
  expect(row("codex").textContent).toContain("Research will keep access");
  expect(row("codex").textContent).not.toContain("Specific");
  expect(row("codex").textContent).toContain(isAdmin ? "Change it in Roles & Groups." : "Ask an Admin to change it.");
  expect(row("codex").textContent).toContain("Your setup permission was removed.");
  expect(refreshAuthStatus).toHaveBeenCalledTimes(1);
});
