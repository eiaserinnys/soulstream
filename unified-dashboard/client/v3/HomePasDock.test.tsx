/** @vitest-environment happy-dom */
import { act, createRef, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistentCreateDefaults, PersistentSession } from "../lib/persistent-sessions";
import { HomePasDock, type HomePasDockHandle, type HomePasDockProps } from "./HomePasDock";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

const listingState = vi.hoisted(() => ({
  sessions: [] as PersistentSession[],
  loading: false,
  error: null as string | null,
  retry: vi.fn(),
  defaults: null as PersistentCreateDefaults | null,
  applySaved: vi.fn(),
  api: {} as any,
  selectedSessionId: null as string | null,
  selectSession: vi.fn(),
  calls: [] as Array<{ email: string | null }>,
}));

vi.mock("./use-persistent-session-listing", () => ({
  usePersistentSessionListing: (email: string | null) => {
    listingState.calls.push({ email });
    return {
      listing: {
        sessions: listingState.sessions,
        loading: listingState.loading,
        error: listingState.error,
        retry: listingState.retry,
        api: listingState.api,
        defaults: listingState.defaults,
        applySaved: listingState.applySaved,
      },
      selectedSessionId: listingState.selectedSessionId,
      selectSession: listingState.selectSession,
    };
  },
}));

const pasChatState = vi.hoisted(() => ({ args: null as any, result: null as any }));
vi.mock("../constellation/index/use-pas-chat", () => ({
  usePasChat: (args: any) => {
    pasChatState.args = args;
    return pasChatState.result;
  },
}));

const composer = vi.hoisted(() => ({
  insertReference: vi.fn((_sessionId: string, _token: string): boolean => true),
  appendGeneratedText: vi.fn(),
  focusInput: vi.fn(),
}));
const chatViewProps = vi.hoisted(() => ({ current: null as any }));

vi.mock("./PersistentSessionChatView", () => ({
  PersistentSessionChatView: (props: any) => {
    chatViewProps.current = props;
    const register = props.registerGeneratedTextActions;
    useEffect(() => {
      register?.({
        appendGeneratedText: composer.appendGeneratedText,
        focusInput: composer.focusInput,
        insertReference: composer.insertReference,
      });
      return () => register?.(null);
    }, [register]);
    return <div data-testid="home-pas-chat-view" data-session={props.sessionId} data-presentation={props.presentation} data-scope={props.storeScope ? "scoped" : "global"} />;
  },
}));

vi.mock("./PersistentSessionEmptyState", () => ({
  PersistentSessionEmptyState: (props: any) => (
    <div data-testid="home-pas-empty-state" data-admin={String(props.isAdmin)} data-bootstrap={String(Boolean(props.defaults?.bootstrap_enabled))}>
      <button type="button" data-testid="home-pas-empty-create" onClick={props.onCreate}>create</button>
      <button type="button" data-testid="home-pas-empty-agents" onClick={props.onOpenCodingAgents}>agents</button>
    </div>
  ),
}));

vi.mock("./PersistentSessionEntry", () => ({
  PersistentSessionChoiceRow: ({ session, selected, onSelect }: { session: { session_id: string; display_name: string | null }; selected: boolean; onSelect(): void }) => (
    <button type="button" data-session-choice={session.session_id} aria-pressed={selected} onClick={onSelect}>{session.display_name ?? session.session_id}</button>
  ),
}));

function session(id: string, name: string | null): PersistentSession {
  return {
    session_id: id,
    display_name: name,
    node_id: "node-a",
    folder_id: null,
    agent_id: "agent-1",
    agent_name: "에이전트",
    persistent: true,
    settings: {
      default_model: { model_preset: null, reasoning_effort: null },
      fallback_models: [],
      show_generation_separator: true,
      show_character: true,
      show_jev_candidates: true,
      show_work_details: false,
      notify_node_connected: false,
      animate_character: true,
      turn_usage_mode: "collapsed",
      show_turn_usage: false,
    },
    runtime: { current_model: { model: null, model_preset: null, reasoning_effort: null }, pending: null },
  };
}

const defaults = (): PersistentCreateDefaults => ({
  node_id: "node-a",
  preferred_agent_id: null,
  settings: session("template", null).settings,
  initial_instruction: "",
  unavailable_reason: null,
  bootstrap_enabled: true,
});

const chatState = () => ({
  chatReady: true,
  stream: { status: "connected", synchronizedSessionKey: "s-1", reconnect: vi.fn() },
  inputDisabled: false,
  chatProps: {
    chatInputDisabled: false,
    historyEnabled: true,
    loadDisplaySettings: true,
    showRuntimeStrips: false,
    transcriptFallback: null,
    transcriptFallbackLayout: "fill",
    fileUploadUrl: undefined,
  },
});

function props(overrides: Partial<HomePasDockProps> = {}): HomePasDockProps {
  return {
    email: "user@example.com",
    isAdmin: true,
    isMobile: false,
    mode: "default",
    onModeChange: vi.fn(),
    onRestore: vi.fn(),
    isNodeConnected: () => true,
    onCreate: vi.fn(),
    onOpenCodingAgents: vi.fn(),
    ...overrides,
  };
}

describe("HomePasDock", () => {
  let view: DomView;

  beforeEach(() => {
    enableReactAct();
    window.localStorage.clear();
    listingState.sessions = [session("s-1", "PAS 하나"), session("s-2", "PAS 둘")];
    listingState.loading = false;
    listingState.error = null;
    listingState.defaults = null;
    listingState.selectedSessionId = "s-1";
    listingState.retry.mockReset();
    listingState.selectSession.mockReset();
    listingState.calls.length = 0;
    pasChatState.args = null;
    pasChatState.result = chatState();
    composer.insertReference.mockReset().mockReturnValue(true);
    composer.appendGeneratedText.mockReset();
    composer.focusInput.mockReset();
    chatViewProps.current = null;
    view = createDomView();
  });

  afterEach(async () => { await view.dispose(); });

  const render = (overrides: Partial<HomePasDockProps> = {}) => view.render(<HomePasDock {...props(overrides)} />);

  it("shows the PAS header, mode buttons and a scoped manuscript chat view", async () => {
    const onModeChange = vi.fn();
    await render({ onModeChange });

    expect(listingState.calls.at(-1)?.email).toBe("user@example.com");
    const dock = view.container.querySelector<HTMLElement>('[data-testid="home-pas-dock"]')!;
    expect(dock).not.toBeNull();
    expect(dock.dataset.mode).toBe("default");

    const head = view.container.querySelector<HTMLElement>('[data-testid="home-pas-head"]')!;
    expect(head).not.toBeNull();
    expect(head.textContent).toContain("PAS 하나");
    expect(head.querySelector('[data-testid="home-pas-connection"]')?.getAttribute("data-connected")).toBe("true");

    for (const mode of ["collapsed", "default", "expanded"] as const) {
      const button = head.querySelector<HTMLButtonElement>(`[data-mode-button="${mode}"]`)!;
      expect(button).not.toBeNull();
      await act(async () => button.click());
      expect(onModeChange).toHaveBeenLastCalledWith(mode);
    }

    expect(chatViewProps.current).not.toBeNull();
    expect(chatViewProps.current.sessionId).toBe("s-1");
    expect(chatViewProps.current.presentation).toBe("manuscript");
    expect(chatViewProps.current.storeScope).toBeDefined();
    expect(chatViewProps.current.storeScope.store.getState().activeSessionKey).toBe("s-1");
    expect(pasChatState.args.storeScope).toBe(chatViewProps.current.storeScope);
    expect(pasChatState.args.resource?.session_id).toBe("s-1");
    expect(pasChatState.args.email).toBe("user@example.com");
  });

  it("switches PAS from the menu and closes the menu on Escape before the workspace", async () => {
    await render();
    const switchButton = view.container.querySelector<HTMLButtonElement>('[data-testid="home-pas-switch"]')!;
    expect(switchButton).not.toBeNull();
    await act(async () => switchButton.click());

    const menu = view.container.querySelector('[data-testid="home-pas-menu"]');
    expect(menu).not.toBeNull();
    expect(menu!.querySelectorAll("[data-session-choice]")).toHaveLength(2);
    const choice = menu!.querySelector<HTMLButtonElement>('[data-session-choice="s-2"]')!;
    await act(async () => choice.click());
    expect(listingState.selectSession).toHaveBeenCalledWith("s-2");
    expect(view.container.querySelector('[data-testid="home-pas-menu"]')).toBeNull();

    await act(async () => switchButton.click());
    expect(view.container.querySelector('[data-testid="home-pas-menu"]')).not.toBeNull();
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(view.container.querySelector('[data-testid="home-pas-menu"]')).toBeNull();
  });

  it("closes the PAS switch menu on an outside pointerdown", async () => {
    await render();
    const switchButton = view.container.querySelector<HTMLButtonElement>('[data-testid="home-pas-switch"]')!;
    await act(async () => switchButton.click());
    expect(view.container.querySelector('[data-testid="home-pas-menu"]')).not.toBeNull();

    const inside = view.container.querySelector<HTMLElement>('[data-testid="home-pas-menu"]')!;
    await act(async () => { inside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(view.container.querySelector('[data-testid="home-pas-menu"]')).not.toBeNull();

    const outside = document.body.appendChild(document.createElement("div"));
    try {
      await act(async () => { outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
      expect(view.container.querySelector('[data-testid="home-pas-menu"]')).toBeNull();
    } finally {
      outside.remove();
    }
  });

  it("inserts a card reference into the composer, flashes the input and focuses it", async () => {
    const ref = createRef<HomePasDockHandle>();
    await render({ ref });
    const dock = view.container.querySelector<HTMLElement>('[data-testid="home-pas-dock"]')!;
    vi.useFakeTimers();
    try {
      let inserted = false;
      await act(async () => { inserted = ref.current!.insertReference(2742); });
      expect(inserted).toBe(true);
      expect(composer.insertReference).toHaveBeenCalledWith("s-1", "#2742");
      expect(dock.getAttribute("data-ref-flash")).toBe("true");
      await act(async () => { vi.advanceTimersByTime(650); });
      expect(dock.getAttribute("data-ref-flash")).toBeNull();

      composer.insertReference.mockReturnValueOnce(false);
      await act(async () => expect(ref.current!.insertReference(27)).toBe(false));
      expect(dock.getAttribute("data-ref-flash")).toBeNull();

      await act(async () => ref.current!.focusInput());
      expect(composer.focusInput).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the header when collapsed and offers the restore button", async () => {
    const onRestore = vi.fn();
    await render({ mode: "collapsed", onRestore });

    const dock = view.container.querySelector<HTMLElement>('[data-testid="home-pas-dock"]')!;
    expect(dock.dataset.mode).toBe("collapsed");
    expect(view.container.querySelector('[data-testid="home-pas-head"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="home-pas-chat-view"]')).not.toBeNull();
    const restore = view.container.querySelector<HTMLButtonElement>('[data-testid="home-pas-restore"]')!;
    expect(restore).not.toBeNull();
    expect(restore.textContent).toContain("PAS 채팅 열기");
    await act(async () => restore.click());
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it("hides the connection indicator and keeps the switch closed while there is no session", async () => {
    const connection = () => view.container.querySelector('[data-testid="home-pas-connection"]');
    const switchButton = () => view.container.querySelector<HTMLButtonElement>('[data-testid="home-pas-switch"]')!;

    await render();
    expect(connection()).not.toBeNull();

    listingState.loading = true;
    listingState.sessions = [];
    await render();
    expect(connection()).toBeNull();

    listingState.loading = false;
    listingState.error = "목록 실패";
    await render();
    expect(connection()).toBeNull();

    listingState.error = null;
    listingState.defaults = defaults();
    await render();
    expect(connection()).toBeNull();
    expect(switchButton().disabled).toBe(true);
    await act(async () => switchButton().click());
    expect(view.container.querySelector('[data-testid="home-pas-menu"]')).toBeNull();
    expect(switchButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("renders loading, error and empty PAS list states", async () => {
    listingState.loading = true;
    await render();
    expect(view.container.querySelector('[role="status"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="home-pas-chat-view"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="home-pas-empty-state"]')).toBeNull();

    listingState.loading = false;
    listingState.error = "목록 실패";
    await render();
    expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
    const retry = Array.from(view.container.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent?.trim() === "다시 시도")!;
    expect(retry).toBeDefined();
    await act(async () => retry.click());
    expect(listingState.retry).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[data-testid="home-pas-chat-view"]')).toBeNull();

    listingState.error = null;
    listingState.sessions = [];
    listingState.defaults = defaults();
    const onCreate = vi.fn();
    const onOpenCodingAgents = vi.fn();
    await render({ onCreate, onOpenCodingAgents });
    const empty = view.container.querySelector<HTMLElement>('[data-testid="home-pas-empty-state"]')!;
    expect(empty).not.toBeNull();
    expect(empty.dataset.admin).toBe("true");
    expect(empty.dataset.bootstrap).toBe("true");
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="home-pas-empty-create"]')!.click());
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="home-pas-empty-agents"]')!.click());
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onOpenCodingAgents).toHaveBeenCalledTimes(1);
  });
});
