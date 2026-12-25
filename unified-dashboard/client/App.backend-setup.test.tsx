/** @vitest-environment jsdom */
import { act } from "react";
import { navigateDashboard } from "./dashboard-navigation";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setI18n } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { App } from "./App";
import { advance, click, createDomView, enableReactAct } from "./tests/dom_test_helpers";
import { PersistentSessionEmptyState } from "./v3/PersistentSessionEmptyState";
import type { PersistentCreateDefaults } from "./lib/persistent-sessions";

const holder = vi.hoisted(() => ({ admin: true }));
const bootstrap = vi.hoisted(() => vi.fn(async () => ({ created: true, session_id: "first" })));
vi.mock("@seosoyoung/soul-ui", async importOriginal => ({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: { email: "admin@example.test", isAdmin: holder.admin, manageableBackends: ["codex"] }, isAuthenticated: true, isLoading: false }),
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("./v3/DashboardInternalLinks", () => ({
  DashboardInternalLinks: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./v3/V3DashboardLayout", () => ({ V3DashboardLayout: () => <main>Board<PersistentSessionEmptyState api={{ bootstrap }} defaults={{ bootstrap_enabled: true, unavailable_reason: null } as PersistentCreateDefaults}
    isAdmin onCreate={() => {}} onOpenCodingAgents={() => {}} /></main> }));
vi.mock("./v3/PersistentSessionScreen", () => ({
  PersistentSessionScreen: ({ sessionId }: { sessionId?: string }) => sessionId ? <main>{sessionId}</main> :
    <PersistentSessionEmptyState api={{ bootstrap }} defaults={{ bootstrap_enabled: true, unavailable_reason: null } as PersistentCreateDefaults}
      isAdmin onCreate={() => {}} onOpenCodingAgents={() => {}} />,
}));

enableReactAct();
let view: ReturnType<typeof createDomView>;
let pending: boolean;
let checks: number;
beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/");
  setI18n(createI18n("en"));
  bootstrap.mockClear();
  pending = false;
  checks = 0;
  view = createDomView();
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/backend-setup") {
      checks++;
      return Response.json({ pending, show: !pending, nodes: [{ name: "desk", system: "linux", sandbox: false,
        backends: [{ id: "codex", state: pending ? "unknown" : "not_connected", accounts: [] }] }] });
    }
    if (path === "/api/backend-setup/skip") return Response.json({ skipped: true });
    return Response.json({ sessions: [], total: 0 });
  });
});
afterEach(async () => {
  holder.admin = true;
  await view.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  history.replaceState(null, "", "/");
});
it.each(["/", "/persistent"])("protects default startup at %s before automatic session creation", async path => {
  history.replaceState(null, "", path);
  await view.render(<App />);
  expect(location.pathname).toBe("/persistent");
  expect(view.container.textContent).toContain("Set up AI backends");
  expect(bootstrap).not.toHaveBeenCalled();
  await click(Array.from(view.container.querySelectorAll("button")).find(b => b.textContent === "Skip for now")!);
  expect(bootstrap).toHaveBeenCalledTimes(1);
});
it.each(["default", "board"])("keeps the board reachable while unknown with %s preferences", async preference => {
  if (preference === "board") localStorage.setItem("soulstream-pas-device:admin@example.test", JSON.stringify({ startScreen: "board" }));
  vi.useFakeTimers();
  pending = true;
  await view.render(<App />);
  for (let i = 0; i < 10; i++) await advance(2000);
  expect(checks).toBeGreaterThanOrEqual(11);
  expect(view.container.textContent).toContain("Board");
  expect(bootstrap).not.toHaveBeenCalled();
  pending = false;
  await advance(2000);
  expect(view.container.textContent).toContain("Set up AI backends");
  expect(bootstrap).not.toHaveBeenCalled();
});

it("keeps the existing screen mounted across the initial setup read and session navigation", async () => {
  history.replaceState(null, "", "/persistent/existing");
  let finish!: (response: Response) => void;
  const read = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", read);
  await view.render(<App />);
  const existing = view.container.querySelector("main");
  expect(existing?.textContent).toBe("existing");
  await act(async () => finish(Response.json({ show: false, pending: false, nodes: [] })));
  expect(view.container.querySelector("main")).toBe(existing);
  await act(async () => navigateDashboard("/persistent"));
  expect(read).toHaveBeenCalledTimes(1);
});

it("renders the board immediately without remounting when setup is unnecessary", async () => {
  // Hold the fake automatic navigation so we compare the board on the same route.
  bootstrap.mockImplementationOnce(() => new Promise(() => {}));
  localStorage.setItem("soulstream-pas-device:admin@example.test", JSON.stringify({ startScreen: "board" }));
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  await view.render(<App />);
  const board = view.container.querySelector("main");
  expect(board?.textContent).toContain("Board");
  expect(bootstrap).not.toHaveBeenCalled();
  await act(async () => finish(Response.json({ show: false, pending: false, nodes: [] })));
  expect(view.container.querySelector("main")).toBe(board);
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("stops polling on repeated provider errors and offers manual setup and Skip", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (path: string) => {
    if (path !== "/api/backend-setup") return Response.json({ sessions: [] });
    checks++;
    return Response.json({ show: false, pending: true, usageError: true, nodes: [{
      name: "desk", system: "linux", sandbox: true, backends: [
        { id: "claude", state: "not_connected", accounts: [] },
        { id: "codex", state: "unknown", accounts: [] },
      ],
    }] });
  });
  await view.render(<App />);
  for (let i = 0; i < 6; i++) await advance(2000);
  expect(checks).toBe(3);
  expect(bootstrap).not.toHaveBeenCalled();
  const find = (label: string) => Array.from(view.container.querySelectorAll("button")).find(b => b.textContent === label)!;
  await click(find("Set up AI backends"));
  expect(find("Connect").disabled).toBe(false);
  await click(find("Skip for now"));
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("opens startup for a Codex setup holder without the Admin pointer", async () => {
  holder.admin = false;
  await view.render(<App />);
  expect(view.container.textContent).toContain("Set up AI backends");
  expect(view.container.textContent).not.toContain("Default users");
});

it.each([true, false])("empty state offers connect only with setup access (%s)", async canManageAccounts => {
  const defaults = { bootstrap_enabled: true, unavailable_reason: "no_model" } as PersistentCreateDefaults;
  await view.render(<PersistentSessionEmptyState defaults={defaults} api={{ bootstrap }} isAdmin={canManageAccounts}
    onCreate={() => {}} onOpenCodingAgents={() => {}} />);
  expect(view.container.textContent?.includes("Connect a coding agent")).toBe(canManageAccounts);
  expect(view.container.textContent?.includes("An admin must sign in")).toBe(!canManageAccounts);
});
