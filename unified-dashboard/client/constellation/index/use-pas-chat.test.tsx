/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatSessionStore, useDashboardStore, type ChatSessionStoreScope, type SessionSummary } from "@seosoyoung/soul-ui";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { orchestratorSessionProvider } from "../../providers";
import { createDomView, enableReactAct, settle, type DomView } from "../../tests/dom_test_helpers";
import { usePasChat, type PasChatState } from "./use-pas-chat";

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
let pasResult: PasChatState | null = null;

function PasProbe({ target, storeScope, connected = true }: { target: PersistentSession | null; storeScope?: ChatSessionStoreScope; connected?: boolean }) {
  pasResult = usePasChat({
    resource: target,
    email: "user@example.com",
    onConnectionError: () => undefined,
    isNodeConnected: () => connected,
    isMobile: false,
    storeScope,
  });
  return null;
}

function globalSnapshot() {
  const state = useDashboardStore.getState();
  return {
    activeSessionKey: state.activeSessionKey,
    activeSessionSummary: state.activeSessionSummary,
    activeTab: state.activeTab,
    persistentSessionDisplaySettings: state.persistentSessionDisplaySettings,
    catalog: state.catalog,
  };
}

function seedGlobalSession(sessionId: string, showWorkDetails: boolean) {
  const state = useDashboardStore.getState();
  state.setActiveSession(sessionId);
  state.setActiveSessionSummary(summary(sessionId));
  state.setActiveTab("feed");
  state.setPersistentSessionDisplaySettings(sessionId, settings({ show_work_details: showWorkDetails }));
}

describe("usePasChat storeScope", () => {
  beforeEach(() => {
    enableReactAct();
    useDashboardStore.getState().reset();
    providerCalls.length = 0;
    pasResult = null;
    view = createDomView();
  });

  afterEach(async () => {
    await view.dispose();
    vi.restoreAllMocks();
  });

  it("activates the PAS in the scoped store without touching the global active session", async () => {
    seedGlobalSession("global-1", true);
    useDashboardStore.setState({ catalog: { folders: [], sessionList: [summary("pas-1")] } as any });
    const fetchSessions = vi.spyOn(orchestratorSessionProvider, "fetchSessions");
    const before = globalSnapshot();
    const scope = createChatSessionStore("pas-1");

    await view.render(<PasProbe target={resource("pas-1", { show_work_details: true })} storeScope={scope} />);
    await settle(2);

    const scoped = scope.store.getState();
    expect(scoped.activeSessionKey).toBe("pas-1");
    expect(scoped.activeSessionSummary?.agentSessionId).toBe("pas-1");
    expect(scoped.activeSessionSummary?.nodeId).toBe("node-a");
    expect(scoped.activeTab).toBe("chat");
    expect(scoped.persistentSessionDisplaySettings?.sessionId).toBe("pas-1");
    expect(scoped.persistentSessionDisplaySettings?.showWorkDetails).toBe(true);
    expect(fetchSessions).not.toHaveBeenCalled();
    expect(globalSnapshot()).toEqual(before);

    const options = providerCalls.at(-1)!;
    expect(options.store).toBe(scope.store);
    expect(options.sessionKey).toBe("pas-1");
    expect(pasResult?.chatReady).toBe(true);
    expect(pasResult?.inputDisabled).toBe(false);
    expect(pasResult?.chatProps.showRuntimeStrips).toBe(true);
    expect(pasResult?.chatProps.fileUploadUrl).toBe("/api/attachments/sessions?nodeId=node-a");

    await view.dispose();
    expect(scope.store.getState().activeSessionKey).toBeNull();
    expect(scope.store.getState().activeSessionSummary).toBeNull();
    expect(globalSnapshot()).toEqual(before);
  });

  it("prefers the scoped summary and applies the resource settings only to the scoped store", async () => {
    seedGlobalSession("global-2", true);
    useDashboardStore.setState({ catalog: { folders: [], sessionList: [summary("pas-1", "node-global")] } as any });
    const fetchSessions = vi.spyOn(orchestratorSessionProvider, "fetchSessions");
    const before = globalSnapshot();
    const scope = createChatSessionStore("pas-1");
    scope.store.getState().setActiveSessionSummary(summary("pas-1", "node-scoped"));
    scope.store.getState().setPersistentSessionDisplaySettings("pas-1", settings({ show_work_details: true }));

    await view.render(<PasProbe target={resource("pas-1", { show_work_details: false })} storeScope={scope} />);
    await settle(2);

    expect(fetchSessions).not.toHaveBeenCalled();
    expect(scope.store.getState().activeSessionSummary?.nodeId).toBe("node-scoped");
    expect(scope.store.getState().persistentSessionDisplaySettings?.showWorkDetails).toBe(false);
    expect(pasResult?.chatProps.fileUploadUrl).toBe("/api/attachments/sessions?nodeId=node-scoped");
    expect(providerCalls.at(-1)?.store).toBe(scope.store);
    expect(globalSnapshot()).toEqual(before);
  });

  it("keeps the existing global active-session behavior without storeScope", async () => {
    seedGlobalSession("other-1", false);
    useDashboardStore.setState({ catalog: { folders: [], sessionList: [summary("pas-1", "node-a")] } as any });

    await view.render(<PasProbe target={resource("pas-1", { show_work_details: true })} />);
    await settle(2);

    const global = useDashboardStore.getState();
    expect(global.activeSessionKey).toBe("pas-1");
    expect(global.activeSessionSummary?.agentSessionId).toBe("pas-1");
    expect(global.activeTab).toBe("chat");
    expect(global.persistentSessionDisplaySettings?.sessionId).toBe("pas-1");
    expect(global.persistentSessionDisplaySettings?.showWorkDetails).toBe(true);
    const options = providerCalls.at(-1)!;
    expect(options.store).toBeUndefined();
    expect(options.sessionKey).toBe("pas-1");
    expect(pasResult?.chatReady).toBe(true);

    await view.dispose();
    expect(useDashboardStore.getState().activeSessionKey).toBeNull();
    expect(useDashboardStore.getState().activeSessionSummary).toBeNull();
  });
});
