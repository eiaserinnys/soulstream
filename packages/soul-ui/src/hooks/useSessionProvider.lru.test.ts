/**
 * @vitest-environment happy-dom
 */

import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSessionProvider } from "./useSessionProvider";
import { useDashboardStore } from "../stores/dashboard-store";
import { DetailCursorStore } from "../providers/detail-cursor-store";
import type { SessionStorageProvider } from "../providers/types";
import type { SoulSSEEvent } from "../shared/types";
import { mountTestRoot, reactTestEnvironment, type TestMount } from "./tests/render-session.test-fixture";

const SCOPE = "https://dashboard.test|owner";
const originalClearTree = useDashboardStore.getState().clearTree;

function createProvider() {
  const resumedFrom: Array<[string, number]> = [];
  let emit: ((event: SoulSSEEvent, eventId: number) => void) | null = null;
  const provider = {
    detailCursorStore: new DetailCursorStore(),
    subscribe(sessionKey, onEvent, onStatusChange, options) {
      resumedFrom.push([sessionKey, options?.lastEventId ?? 0]);
      emit = onEvent;
      onStatusChange?.("connected");
      return () => undefined;
    },
  } as Partial<SessionStorageProvider> as SessionStorageProvider;
  return {
    provider,
    resumedFrom,
    send: (text: string, eventId: number) => emit?.({ type: "user_message", text } as SoulSSEEvent, eventId),
  };
}

function Probe({ sessionKey, provider }: { sessionKey: string; provider: SessionStorageProvider }) {
  useSessionProvider({ sessionKey, cursorScope: SCOPE, getSessionProvider: () => provider });
  return null;
}

const contents = () => useDashboardStore.getState().tree?.children.map((node) => node.content) ?? [];

describe("useSessionProvider tree cache", () => {
  let view: TestMount;
  let source: ReturnType<typeof createProvider>;
  let clearTree: ReturnType<typeof vi.fn>;

  async function open(sessionKey: string) {
    await act(async () => {
      useDashboardStore.getState().setActiveSession(sessionKey);
      view.root.render(createElement(Probe, { sessionKey, provider: source.provider }));
    });
  }

  async function receive(text: string, eventId: number) {
    await act(async () => {
      source.send(text, eventId);
      await vi.advanceTimersByTimeAsync(50);
    });
  }

  beforeEach(() => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    useDashboardStore.getState().reset();
    clearTree = vi.fn(originalClearTree);
    useDashboardStore.setState({ clearTree });
    view = mountTestRoot();
    source = createProvider();
  });

  afterEach(async () => {
    await act(async () => view.root.unmount());
    view.container.remove();
    useDashboardStore.setState({ clearTree: originalClearTree });
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    vi.useRealTimers();
  });

  it("restores a revisited session without clearing and resumes after its last event", async () => {
    await open("alpha");
    await receive("from alpha", 11);
    await open("beta");
    await receive("from beta", 21);
    clearTree.mockClear();

    await open("alpha");

    expect(clearTree).not.toHaveBeenCalled();
    expect(contents()).toEqual(["from alpha"]);
    expect(source.resumedFrom.at(-1)).toEqual(["alpha", 11]);
    await receive("more alpha", 12);
    expect(contents()).toEqual(["from alpha", "more alpha"]);
  });

  it("keeps the 15 most recently left sessions and evicts the oldest", async () => {
    const keys = Array.from({ length: 17 }, (_, index) => `session-${index}`);
    for (const [index, key] of keys.entries()) {
      await open(key);
      await receive(`from ${key}`, index + 1);
    }

    clearTree.mockClear();
    await open(keys[1]);
    expect(clearTree).not.toHaveBeenCalled();
    expect(contents()).toEqual([`from ${keys[1]}`]);

    await open(keys[0]);
    expect(clearTree).toHaveBeenCalled();
    expect(contents()).toEqual([]);
  });
});
