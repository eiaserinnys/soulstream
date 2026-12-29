/** @vitest-environment happy-dom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobilePlannerTabs } from "./MobilePlannerTabs";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

vi.mock("@seosoyoung/soul-ui", async () => {
  const actual = await vi.importActual<typeof import("@seosoyoung/soul-ui")>("@seosoyoung/soul-ui");
  return { ...actual, useGlassSurface: () => false };
});

enableReactAct();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  ({ container: host, root } = createDomView());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

it("draws the four tab icons as 18px single-colour line SVGs instead of emoji", () => {
  act(() => root.render(<MobilePlannerTabs activeTab="projects" onSelect={() => undefined} />));
  expect(tabs()).toHaveLength(4);
  for (const tab of tabs()) {
    expect(tab.querySelector(".v3-emoji")).toBeNull();
    expect(tab.textContent).not.toMatch(/[▦📁📋💬]/u);
    const svg = tab.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("width")).toBe("18");
    expect(svg!.getAttribute("height")).toBe("18");
    expect(svg!.getAttribute("fill")).toBe("none");
    expect(svg!.getAttribute("stroke")).toBe("currentColor");
    expect(svg!.getAttribute("aria-hidden")).toBe("true");
  }
  expect(new Set(tabs().map((tab) => tab.querySelector("svg")!.getAttribute("stroke-width"))).size).toBe(1);
});

it("keeps the active tab state and selection callback", () => {
  const onSelect = vi.fn();
  act(() => root.render(<MobilePlannerTabs activeTab="chat" onSelect={onSelect} />));
  expect(tabs().filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.dataset.testid)).toEqual(["v3-mobile-tab-chat"]);
  expect(tabs().filter((tab) => tab.classList.contains("is-active"))).toHaveLength(1);
  act(() => tabs()[0].click());
  expect(onSelect).toHaveBeenCalledWith("today");
});
