/** @vitest-environment happy-dom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

enableReactAct();

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useAuth: () => ({
      isLoading: false,
      authEnabled: true,
      devModeEnabled: false,
      isAuthenticated: true,
      user: { email: "admin@example.com", name: "Admin", isAdmin: true },
      refreshAuthStatus: vi.fn(),
      logout: vi.fn(),
      devLogin: vi.fn(),
    }),
  };
});
vi.mock("../hooks/useConfigSettings", () => ({
  useConfigSettings: () => ({
    categories: [],
    formData: {},
    loading: false,
    saving: false,
    error: null,
    result: null,
    changedKeys: [],
    hasChanges: false,
    updateField: vi.fn(),
    save: vi.fn(),
  }),
}));
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  ({ container: host, root } = createDomView());
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
import { ConfigModal } from "./ConfigModal";
vi.mock("./AccessExplainTab", () => ({ AccessExplainTab: () => <p data-testid="access-result" /> }));
it.each([false, true])("opens Access explain from the role editor (mobile %s)", async (mobile) => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: mobile && media === "(max-width: 40rem)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  await act(async () => root.render(<ConfigModal open initialTab="users" onOpenChange={() => {}} />));
  const link = document.querySelector<HTMLButtonElement>('[data-testid="backend-rules"] > button')!;
  await act(async () => link.click());
  expect(document.querySelector('[data-testid="access-result"]')).toBeTruthy();
});
