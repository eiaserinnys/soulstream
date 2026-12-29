/** @vitest-environment happy-dom */
import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { createDomView } from "./tests/dom_test_helpers";
vi.mock('./v3/use-persistent-session-startup',()=>({usePersistentSessionStartup:()=>null}));
// Route tests isolate screen selection; provider behavior is covered separately.
vi.mock("./v3/DashboardInternalLinks", () => ({
  DashboardInternalLinks: ({ children }: { children: import("react").ReactNode }) => children,
}));

vi.mock("./v3/V3DashboardLayout", () => ({
  V3DashboardLayout: () => <div data-testid="dashboard" />,
}));
vi.mock("./v3/ComponentsReviewLayout", () => ({
  ComponentsReviewLayout: () => <main data-testid="standalone-review" />,
}));
vi.mock("./v3/IosComponentsReviewPage", () => ({
  IosComponentsReviewPage: ({ section }: { section?: string }) => <main data-testid="ios-review" data-section={section} />,
}));
vi.mock("./constellation/review/ConstellationReviewPage", () => ({
  ConstellationReviewPage: () => <main data-testid="constellation-review-route" />,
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

it("opens /components independently and restores the dashboard on navigation", async () => {
  window.history.replaceState(null, "", "/components");
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="standalone-review"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="dashboard"]')).toBeNull();

  window.history.pushState(null, "", "/");
  flushSync(() => window.dispatchEvent(new PopStateEvent("popstate")));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="dashboard"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="standalone-review"]')).toBeNull();
});

it.each(["/components/ios", "/components/ios/"])("opens %s independently on direct entry", async pathname => {
  window.history.replaceState(null, "", pathname);
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="ios-review"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="dashboard"]')).toBeNull();
  expect(container.querySelector('[data-testid="standalone-review"]')).toBeNull();
});

it.each(["/components/constellation", "/components/constellation/"])("opens %s independently on direct entry", async pathname => {
  window.history.replaceState(null, "", pathname);
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="constellation-review-route"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="dashboard"]')).toBeNull();
  expect(container.querySelector('[data-testid="standalone-review"]')).toBeNull();
});

it("keeps other components paths on the existing dashboard route", async () => {
  window.history.replaceState(null, "", "/components/ios/other");
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="dashboard"]')).not.toBeNull());
  expect(container.querySelector('[data-testid="ios-review"]')).toBeNull();
});

it.each(["/dialogues/ios", "/dialogues/ios/"])("opens %s with the RN dialogues section", async pathname => {
  window.history.replaceState(null, "", pathname);
  flushSync(() => root.render(<App />));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="ios-review"]')?.getAttribute("data-section")).toBe("dialogues"));
  expect(container.querySelector('[data-testid="dashboard"]')).toBeNull();
});

vi.mock('./v3/PersistentSessionScreen',()=>({PersistentSessionScreen:({sessionId}:{sessionId?:string})=><main data-testid="persistent" data-session={sessionId}/> }));
it.each(['/persistent','/persistent/pas-1'])('opens %s independently and returns home',async pathname=>{
 window.history.replaceState(null,'',pathname);flushSync(()=>root.render(<App/>));
 await vi.waitFor(()=>expect(container.querySelector('[data-testid="persistent"]')).not.toBeNull());
 expect(container.querySelector('[data-testid="dashboard"]')).toBeNull();
 window.history.pushState(null,'','/');flushSync(()=>window.dispatchEvent(new PopStateEvent('popstate')));
 await vi.waitFor(()=>expect(container.querySelector('[data-testid="dashboard"]')).not.toBeNull());
});
