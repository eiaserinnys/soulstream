/** @vitest-environment happy-dom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { V3GlobalToolbar } from "./V3GlobalToolbar";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

vi.mock("@seosoyoung/soul-ui", async () => {
  const actual = await vi.importActual<typeof import("@seosoyoung/soul-ui")>("@seosoyoung/soul-ui");
  return {
    ...actual,
    useAtomPublicUrl: () => null,
    useIsMobile: () => false,
    ThemeToggle: () => <button aria-label="테마 전환" data-testid="theme-toggle" />,
    useGlassSurface: () => false,
    useLiquidLens: () => undefined,
  };
});
vi.mock("../components/ConfigButton", () => ({ ConfigButton: () => <button aria-label="설정" /> }));
vi.mock("./PersistentSessionEntry", () => ({ PersistentSessionEntry: () => <button aria-label="PAS 열기" /> }));
vi.mock("../dashboard-navigation", () => ({ navigateDashboard: vi.fn() }));

enableReactAct();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  ({ container: host, root } = createDomView());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.documentElement.removeAttribute("data-design");
});

const renderToolbar = (variant: "default" | "minimal") => act(() => root.render(
  <V3GlobalToolbar variant={variant} appearance={variant === "minimal" ? "bare" : "default"} onOpenConfig={() => undefined} onOpenSearch={() => undefined} />,
));
const themeToggles = () => host.querySelectorAll('[data-testid="theme-toggle"]').length;

for (const variant of ["default", "minimal"] as const) {
  it(`hides the theme toggle in the ${variant} header while the index design is active`, () => {
    document.documentElement.setAttribute("data-design", "index");
    renderToolbar(variant);
    expect(themeToggles()).toBe(0);
  });

  it(`keeps the theme toggle in the ${variant} header outside the index design`, () => {
    renderToolbar(variant);
    expect(themeToggles()).toBe(1);
  });
}

it("drops and restores the theme toggle when the design attribute changes", async () => {
  renderToolbar("default");
  expect(themeToggles()).toBe(1);
  await act(async () => { document.documentElement.setAttribute("data-design", "index"); await Promise.resolve(); });
  expect(themeToggles()).toBe(0);
  await act(async () => { document.documentElement.removeAttribute("data-design"); await Promise.resolve(); });
  expect(themeToggles()).toBe(1);
});
