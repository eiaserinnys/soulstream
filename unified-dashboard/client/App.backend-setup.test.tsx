/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setI18n } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { App } from "./App";
import { advance, click, createDomView, enableReactAct } from "./tests/dom_test_helpers";
import { PersistentSessionEmptyState } from "./v3/PersistentSessionEmptyState";
import type { PersistentCreateDefaults } from "./lib/persistent-sessions";

const bootstrap = vi.hoisted(() => vi.fn(async () => ({ created: true, session_id: "first" })));
vi.mock("@seosoyoung/soul-ui", async importOriginal => ({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: { email: "admin@example.test", isAdmin: true }, isAuthenticated: true, isLoading: false }),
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
