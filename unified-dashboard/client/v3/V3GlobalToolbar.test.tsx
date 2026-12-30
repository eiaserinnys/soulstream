/** @vitest-environment jsdom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { V3GlobalToolbar } from "./V3GlobalToolbar";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

const mocks = vi.hoisted(() => ({ atom: null as string | null, mobile: false, navigate: vi.fn() }));
vi.mock("@seosoyoung/soul-ui", async () => {
  const actual = await vi.importActual<typeof import("@seosoyoung/soul-ui")>("@seosoyoung/soul-ui");
  return {
    ...actual,
    useAtomPublicUrl: () => mocks.atom,
    useIsMobile: () => mocks.mobile,
    ThemeToggle: () => <button aria-label="테마 전환" />,
    useGlassSurface: () => false,
    useLiquidLens: () => undefined,
  };
});
vi.mock("../components/ConfigButton", () => ({ ConfigButton: () => <button aria-label="설정" /> }));
vi.mock("./PersistentSessionEntry", () => ({ PersistentSessionEntry: () => <button aria-label="PAS 열기" data-testid="persistent-session-entry-stub" /> }));
vi.mock("../dashboard-navigation", () => ({ navigateDashboard: (...args: unknown[]) => mocks.navigate(...args) }));

enableReactAct();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mocks.atom = null;
  mocks.mobile = false;
  mocks.navigate.mockClear();
  ({ container: host, root } = createDomView());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const minimalToolbar = (onToggleUsage = vi.fn()) => (
  <V3GlobalToolbar
    variant="minimal"
    appearance="bare"
    sessionName="대화 제목"
    agentName="새마음 (PAS)"
    agentOnly={false}
    sessionSwitch={<button aria-label="영구 세션 바꾸기" />}
    showWeeklyUsage
    onToggleUsage={onToggleUsage}
    onOpenConfig={() => undefined}
  />
);
const defaultToolbar = () => <V3GlobalToolbar onOpenConfig={() => undefined} onOpenSearch={() => undefined} />;
const actionLabels = () => [...host.querySelector(".dashboard-toolbar-actions")!.children].map(element => element.getAttribute("aria-label"));
const constellationButton = () => host.querySelector<HTMLButtonElement>('[data-testid="constellation-entry"]');

it("uses the actual agent name in the minimal PAS header and keeps a stable usage toggle", () => {
  const onToggleUsage = vi.fn();
  act(() => root.render(minimalToolbar(onToggleUsage)));

  const brand = host.querySelector(".persistent-session-brand")!;
  expect(brand.textContent).toContain("소울스트림");
  expect(brand.textContent).toContain("새마음 (PAS)");
  expect(brand.textContent).not.toContain("대화 제목");
  expect(actionLabels()).toEqual(["영구 세션 바꾸기", "홈", "Constellation", "프로세스 관제", "테마 전환", "주간 사용량", "설정"]);

  const toggle = host.querySelector<HTMLButtonElement>(".persistent-session-weekly-usage-toggle")!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute("aria-label")).toBe("주간 사용량");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(toggle.getAttribute("type")).toBe("button");
  act(() => toggle.click());
  expect(onToggleUsage).toHaveBeenCalledOnce();
});

it("puts the constellation entry right after the home button in the minimal toolbar", () => {
  act(() => root.render(minimalToolbar()));
  const constellation = constellationButton()!;
  const home = host.querySelector<HTMLButtonElement>('[aria-label="홈"]')!;
  expect(constellation).not.toBeNull();
  expect(home.nextElementSibling).toBe(constellation);
  expect(constellation.getAttribute("aria-label")).toBe("Constellation");
  expect(constellation.getAttribute("title")).toBe("Constellation 모드");
  act(() => constellation.click());
  expect(mocks.navigate).toHaveBeenCalledWith("/constellation");
});

it("puts the constellation entry right after the PAS entry in the default toolbar and pushes its path", () => {
  act(() => root.render(defaultToolbar()));
  const constellation = constellationButton()!;
  const pasEntry = host.querySelector('[data-testid="persistent-session-entry-stub"]')!;
  expect(constellation).not.toBeNull();
  expect(pasEntry.nextElementSibling).toBe(constellation);
  expect(actionLabels()).toEqual(["PAS 열기", "Constellation", "프로세스 관제", "설정", "테마 전환"]);
  act(() => constellation.click());
  expect(mocks.navigate).toHaveBeenCalledWith("/constellation");
});

it("hides the constellation entry in both toolbars below 768px", () => {
  mocks.mobile = true;
  act(() => root.render(defaultToolbar()));
  expect(constellationButton()).toBeNull();
  act(() => root.render(minimalToolbar()));
  expect(constellationButton()).toBeNull();
});

it("puts the atom button right before the settings button in the minimal toolbar when atom is connected", () => {
  mocks.atom = "https://atom.example.test";
  act(() => root.render(minimalToolbar()));
  expect(actionLabels()).toEqual(["영구 세션 바꾸기", "홈", "Constellation", "프로세스 관제", "테마 전환", "주간 사용량", "atom 열기", "설정"]);
  expect(host.querySelector('[data-testid="atom-dashboard-button"]')?.getAttribute("aria-label")).toBe("atom 열기");
});

it("opens the atom dashboard in a new tab without an opener", () => {
  mocks.atom = "https://atom.example.test";
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    act(() => root.render(minimalToolbar()));
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="atom-dashboard-button"]')!.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("https://atom.example.test", "_blank", "noopener,noreferrer");
  } finally {
    open.mockRestore();
  }
});

it("leaves the default toolbar brand, search, and actions intact", () => {
  act(() => root.render(
    <V3GlobalToolbar
      onOpenConfig={() => undefined}
      onOpenSearch={() => undefined}
      onToggleUsage={() => undefined}
      showWeeklyUsage
    />,
  ));

  expect(host.querySelector(".dashboard-floating-toolbar .dashboard-toolbar-brand")?.textContent).toContain("Soulstream");
  expect(host.querySelector('[aria-label="세션 검색 열기"]')).not.toBeNull();
  expect(host.querySelector(".persistent-session-weekly-usage-toggle")).toBeNull();
});

it("shows the atom button in the default toolbar between the constellation entry and settings, and hides it without an address", () => {
  act(() => root.render(defaultToolbar()));
  expect(host.querySelector('[data-testid="atom-dashboard-button"]')).toBeNull();
  expect(actionLabels()).toEqual(["PAS 열기", "Constellation", "프로세스 관제", "설정", "테마 전환"]);

  mocks.atom = "https://atom.example.test";
  act(() => root.render(defaultToolbar()));
  expect(actionLabels()).toEqual(["PAS 열기", "Constellation", "프로세스 관제", "atom 열기", "설정", "테마 전환"]);
});

it("puts the process control entry right after the constellation entry in both toolbars and pushes its path", () => {
  act(() => root.render(defaultToolbar()));
  const processEntry = host.querySelector<HTMLButtonElement>('[data-testid="process-control-entry"]')!;
  expect(processEntry).not.toBeNull();
  expect(processEntry.getAttribute("aria-label")).toBe("프로세스 관제");
  expect(processEntry.getAttribute("title")).toBe("자동화와 가드 규칙의 처리 흐름을 봅니다");
  expect(constellationButton()!.nextElementSibling).toBe(processEntry);
  act(() => processEntry.click());
  expect(mocks.navigate).toHaveBeenCalledWith("/process");

  mocks.navigate.mockClear();
  act(() => root.render(minimalToolbar()));
  const minimalProcess = host.querySelector<HTMLButtonElement>('[data-testid="process-control-entry"]')!;
  expect(constellationButton()!.nextElementSibling).toBe(minimalProcess);
  act(() => minimalProcess.click());
  expect(mocks.navigate).toHaveBeenCalledWith("/process");
});

it("keeps the process control entry visible below 768px in both toolbars while the constellation entry hides", () => {
  mocks.mobile = true;
  act(() => root.render(defaultToolbar()));
  expect(constellationButton()).toBeNull();
  expect(host.querySelector('[data-testid="process-control-entry"]')).not.toBeNull();
  act(() => root.render(minimalToolbar()));
  expect(constellationButton()).toBeNull();
  expect(host.querySelector('[data-testid="process-control-entry"]')).not.toBeNull();
});
