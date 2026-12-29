/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatSessionStore, useDashboardStore, type ChatSessionStoreScope, type SessionSummary } from "@seosoyoung/soul-ui";
import type { PersistentSession } from "../lib/persistent-sessions";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";
import { usePersistentSessionChat, usePersistentSessionFrame } from "./use-persistent-session-chat";

const providerCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@seosoyoung/soul-ui", async original => {
  const actual = await original<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useSessionProvider: (options: Record<string, unknown>) => {
      providerCalls.push(options);
      return {
        status: "connected",
        synchronizedSessionKey: options.sessionKey as string | null,
        reconnect: vi.fn(),
      };
    },
  };
});

const now = "2026-01-01T00:00:00Z";

function settings(patch: Partial<PersistentSession["settings"]> = {}): PersistentSession["settings"] {
  return {
    default_model: { model_preset: null, reasoning_effort: null },
    fallback_models: [],
    show_generation_separator: true,
    show_character: true,
    show_jev_candidates: false,
    show_work_details: false,
    notify_node_connected: false,
    animate_character: true,
    turn_usage_mode: "collapsed",
    show_turn_usage: false,
    ...patch,
  };
}

function resource(sessionId: string, patch: Partial<PersistentSession["settings"]> = {}): PersistentSession {
  return {
    session_id: sessionId,
    display_name: "가상 PAS",
    node_id: "node-a",
    folder_id: null,
    agent_id: "agent-1",
    agent_name: "가상 에이전트",
    persistent: true,
    settings: settings(patch),
    runtime: { current_model: { model: null, model_preset: null, reasoning_effort: null }, pending: null },
  };
}

function summary(sessionId: string, nodeId = "node-a"): SessionSummary {
  return {
    agentSessionId: sessionId,
    displayName: "가상 세션",
    agentName: "가상 에이전트",
    status: "running",
    eventCount: 1,
    createdAt: now,
    updatedAt: now,
    nodeId,
    agentId: "agent-1",
  } as SessionSummary;
}

let view: DomView;
let chatResult: ReturnType<typeof usePersistentSessionChat> | null = null;

function FrameProbe({ target, scope }: { target: PersistentSession; scope?: ChatSessionStoreScope }) {
  usePersistentSessionFrame(target, scope);
  return null;
}

function ChatProbe({ args }: { args: Parameters<typeof usePersistentSessionChat>[0] }) {
  chatResult = usePersistentSessionChat(args);
  return null;
}

function globalSnapshot() {
  const state = useDashboardStore.getState();
  return {
    activeSessionKey: state.activeSessionKey,
    activeSessionSummary: state.activeSessionSummary,
    activeTab: state.activeTab,
    persistentSessionDisplaySettings: state.persistentSessionDisplaySettings,
  };
}

function seedGlobalSession(sessionId: string, showWorkDetails: boolean) {
  const state = useDashboardStore.getState();
  state.setActiveSession(sessionId);
  state.setActiveSessionSummary(summary(sessionId));
  state.setActiveTab("feed");
  state.setPersistentSessionDisplaySettings(sessionId, settings({ show_work_details: showWorkDetails }));
}

describe("usePersistentSessionFrame and usePersistentSessionChat storeScope", () => {
  beforeEach(() => {
    enableReactAct();
    useDashboardStore.getState().reset();
    providerCalls.length = 0;
    chatResult = null;
    view = createDomView();
  });

  afterEach(async () => { await view.dispose(); });

  it("updates only the scoped store when setting up and switching the frame", async () => {
    seedGlobalSession("global-1", true);
    const before = globalSnapshot();
    const scope = createChatSessionStore("pas-1");

    await view.render(<FrameProbe target={resource("pas-1", { show_work_details: false })} scope={scope} />);
    const first = scope.store.getState();
    expect(first.activeSessionKey).toBe("pas-1");
    expect(first.activeSessionSummary).toBeNull();
    expect(first.persistentSessionDisplaySettings?.sessionId).toBe("pas-1");
    expect(first.persistentSessionDisplaySettings?.showWorkDetails).toBe(false);
    expect(globalSnapshot()).toEqual(before);

    await view.render(<FrameProbe target={resource("pas-2", { show_work_details: true })} scope={scope} />);
    const second = scope.store.getState();
    expect(second.activeSessionKey).toBe("pas-2");
    expect(second.persistentSessionDisplaySettings?.sessionId).toBe("pas-2");
    expect(second.persistentSessionDisplaySettings?.showWorkDetails).toBe(true);
    expect(globalSnapshot()).toEqual(before);

    await view.dispose();
    expect(globalSnapshot()).toEqual(before);
  });

  it("keeps the existing global frame behavior without storeScope", async () => {
    await view.render(<FrameProbe target={resource("legacy-1")} />);
    const global = useDashboardStore.getState();
    expect(global.activeSessionKey).toBe("legacy-1");
    expect(global.persistentSessionDisplaySettings?.sessionId).toBe("legacy-1");
  });

  it("reads and writes only the scoped store for chat state and passes it to useSessionProvider", async () => {
    seedGlobalSession("global-1", false);
    const before = globalSnapshot();
    const scope = createChatSessionStore("pas-1");
    scope.store.getState().setActiveSessionSummary(summary("pas-1"));
    scope.store.getState().setPersistentSessionDisplaySettings("pas-1", settings({ show_work_details: true }));

    await view.render(<ChatProbe args={{
      sessionId: "pas-1",
      activated: true,
      error: false,
      errorContent: null,
      loadingLabel: "불러오는 중",
      cursorScope: "scope-a",
      onConnectionError: () => undefined,
      isNodeConnected: () => true,
      isMobile: false,
      storeScope: scope,
    }} />);

    const options = providerCalls.at(-1)!;
    expect(options.store).toBe(scope.store);
    expect(options.sessionKey).toBe("pas-1");
    expect(options.active).toBe(true);
    expect(options.cursorScope).toBe("scope-a");
    expect(chatResult?.chatReady).toBe(true);
    expect(chatResult?.inputDisabled).toBe(false);
    expect(chatResult?.chatProps.historyEnabled).toBe(true);
    expect(chatResult?.chatProps.showRuntimeStrips).toBe(true);
    expect(chatResult?.chatProps.fileUploadUrl).toBe("/api/attachments/sessions?nodeId=node-a");
    expect(globalSnapshot()).toEqual(before);

    await act(async () => { scope.store.getState().setActiveSession("pas-other"); });
    const switched = providerCalls.at(-1)!;
    expect(switched.sessionKey).toBeNull();
    expect(switched.store).toBe(scope.store);
    expect(chatResult?.chatReady).toBe(false);
    expect(globalSnapshot()).toEqual(before);
  });

  it("preserves the global chat behavior without storeScope", async () => {
    seedGlobalSession("pas-legacy", true);
    const before = globalSnapshot();
    await view.render(<ChatProbe args={{
      sessionId: "pas-legacy",
      activated: true,
      error: false,
      errorContent: null,
      loadingLabel: "불러오는 중",
      cursorScope: "scope-global",
      onConnectionError: () => undefined,
      isNodeConnected: () => true,
      isMobile: false,
    }} />);

    const options = providerCalls.at(-1)!;
    expect(options.store).toBeUndefined();
    expect(options.sessionKey).toBe("pas-legacy");
    expect(chatResult?.chatReady).toBe(true);
    expect(chatResult?.chatProps.showRuntimeStrips).toBe(true);
    expect(globalSnapshot()).toEqual(before);
  });
});
