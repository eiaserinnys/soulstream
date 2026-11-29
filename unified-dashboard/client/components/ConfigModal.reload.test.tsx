/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { createDashboardReloadCoordinator } from "../pwa/dashboard-reload";
import { ConfigModal } from "./ConfigModal";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@seosoyoung/soul-ui", async importOriginal => ({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: { email: "qa@example.test", isAdmin: false } }),
}));
vi.mock("../hooks/useConfigSettings", () => ({
  useConfigSettings: () => ({ categories: [], formData: {}, loading: false, saving: false, error: null, result: null, changedKeys: [], hasChanges: false, updateField: vi.fn(), save: vi.fn() }),
}));
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it.each(["close", "unmount"])("defers reload while open and releases on %s", async mode => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ConfigModal open onOpenChange={vi.fn()} />));
  const reload = vi.fn();
  const environment = { document, reload, hasPendingEdits: () => false, flushPendingEdits: async () => true };
  expect(await createDashboardReloadCoordinator(environment).request()).toBe(false);
  expect(document.querySelector("[data-sw-update-banner]")).not.toBeNull();
  expect(reload).not.toHaveBeenCalled();
  if (mode === "close") await act(async () => root.render(<ConfigModal open={false} onOpenChange={vi.fn()} />));
  else await act(async () => root.unmount());
  expect(reload).not.toHaveBeenCalled();
  expect(await createDashboardReloadCoordinator(environment).request()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  if (mode === "close") await act(async () => root.unmount());
});
