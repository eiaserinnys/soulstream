/** @vitest-environment happy-dom */
import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { createDomView } from "./tests/dom_test_helpers";

vi.mock("./v3/use-persistent-session-startup", () => ({ usePersistentSessionStartup: () => null }));
vi.mock("./v3/DashboardInternalLinks", () => ({
  DashboardInternalLinks: ({ children }: { children: import("react").ReactNode }) => children,
}));
vi.mock("./v3/V3DashboardLayout", () => ({
  V3DashboardLayout: () => <div data-testid="dashboard" />,
}));
vi.mock("./constellation/index/ConstellationIndexPage", () => ({
  ConstellationIndexPage: () => <main data-testid="constellation-index-route" />,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  ({ container, root } = createDomView());
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/");
});

it.each(["/constellation", "/constellation/"])("opens %s independently on direct entry", async (pathname) => {
  window.history.replaceState(null, "", pathname);
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="constellation-index-route"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="dashboard"]')).toBeNull();
});

it("returns to the dashboard when leaving the constellation route", async () => {
  window.history.replaceState(null, "", "/constellation");
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="constellation-index-route"]')).not.toBeNull());

  window.history.pushState(null, "", "/");
  flushSync(() => window.dispatchEvent(new PopStateEvent("popstate")));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="dashboard"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="constellation-index-route"]')).toBeNull();
});

it("keeps nested constellation paths on the existing dashboard route", async () => {
  window.history.replaceState(null, "", "/constellation/other");
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="dashboard"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="constellation-index-route"]')).toBeNull();
});
