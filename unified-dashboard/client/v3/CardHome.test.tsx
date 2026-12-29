/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import type { OrchestratorNode } from "../store/orchestrator-store";
import { CardHome, type CardHomeProps } from "./CardHome";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

vi.mock("./HomePasDock", () => ({
  HomePasDock: (props: { mode: string; onModeChange(mode: string): void; showRestore?: boolean }) => (
    <div data-testid="mock-pas-dock" data-mode={props.mode} data-show-restore={String(Boolean(props.showRestore))}>
      <button type="button" data-testid="mock-pas-collapse" onClick={() => props.onModeChange("collapsed")}>collapse</button>
    </div>
  ),
}));

vi.mock("./ManagerCockpit", () => ({
  ManagerCockpit: () => <div data-testid="mock-cockpit" />,
}));

const connectivity: SessionNodeConnectivity = { ready: true, connectedNodeIds: new Set<string>() };
const nodes = new Map<string, OrchestratorNode>();

function props(overrides: Partial<CardHomeProps> = {}): CardHomeProps {
  return {
    cards: [],
    folders: [],
    nodes,
    nodeConnectivity: connectivity,
    onOpenCard: vi.fn(),
    email: null,
    isAdmin: false,
    isMobile: true,
    onCreate: vi.fn(),
    onOpenCodingAgents: vi.fn(),
    ...overrides,
  };
}

describe("CardHome", () => {
  let view: DomView;

  beforeEach(() => {
    enableReactAct();
    vi.stubGlobal("PointerEvent", MouseEvent);
    window.localStorage.clear();
    view = createDomView();
  });

  afterEach(async () => {
    await view.dispose();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  const render = (overrides: Partial<CardHomeProps> = {}) => view.render(<CardHome {...props(overrides)} />);

  it("restores the default PAS dock height when the mobile PAS segment is selected while collapsed", async () => {
    await render({ isMobile: true });
    const home = view.container.querySelector<HTMLElement>('[data-testid="card-home"]')!;
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="mock-pas-collapse"]')!.click());
    expect(home.dataset.pas).toBe("collapsed");

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="home-segment-pas"]')!.click());
    expect(home.dataset.mseg).toBe("pas");
    expect(home.dataset.pas).toBe("default");
  });

  it("removes splitter window listeners when the drag ends through the splitter", async () => {
    const removeListener = vi.spyOn(window, "removeEventListener");
    try {
      await render();
      const splitter = view.container.querySelector<HTMLElement>('[data-testid="home-splitter"]')!;
      await act(async () => { splitter.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); });
      expect(view.container.querySelector<HTMLElement>('[data-testid="card-home"]')!.dataset.resizing).toBe("true");
      removeListener.mockClear();

      await act(async () => { splitter.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 })); });
      const removed = removeListener.mock.calls.map(call => call[0]);
      expect(removed).toEqual(expect.arrayContaining(["pointermove", "pointerup", "pointercancel"]));
      expect(view.container.querySelector<HTMLElement>('[data-testid="card-home"]')!.dataset.resizing).toBeUndefined();
    } finally {
      removeListener.mockRestore();
    }
  });

  it("removes splitter window listeners when unmounted during a drag", async () => {
    const removeListener = vi.spyOn(window, "removeEventListener");
    try {
      await render();
      const splitter = view.container.querySelector<HTMLElement>('[data-testid="home-splitter"]')!;
      await act(async () => { splitter.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); });
      expect(view.container.querySelector<HTMLElement>('[data-testid="card-home"]')!.dataset.resizing).toBe("true");
      removeListener.mockClear();

      await view.dispose();
      const removed = removeListener.mock.calls.map(call => call[0]);
      expect(removed).toEqual(expect.arrayContaining(["pointermove", "pointerup", "pointercancel"]));
    } finally {
      removeListener.mockRestore();
    }
  });
});
