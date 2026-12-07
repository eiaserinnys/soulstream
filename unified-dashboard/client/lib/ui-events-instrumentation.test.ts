import { describe, expect, it } from "vitest";

import {
  initialNavigationTarget,
  navigationSnapshot,
  resolveNavigationTarget,
  subscribeNavigationUiEvents,
  type StoreSubscribable,
} from "./ui-events-instrumentation";
import type { UiEventDraft } from "@seosoyoung/soul-ui";
import type { UiEventType } from "../../../packages/wire-schema/src/ui_events";

type State = Record<string, unknown>;

function fakeStore(initial: State) {
  let state = initial;
  const listeners = new Set<(next: State, previous: State) => void>();
  const store: StoreSubscribable<State> & { set: (patch: State) => void } = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (patch) => {
      const previous = state;
      state = { ...state, ...patch };
      for (const listener of listeners) listener(state, previous);
    },
  };
  return store;
}

function recorder() {
  const events: { type: UiEventType; draft: UiEventDraft | undefined }[] = [];
  return { events, track: (type: UiEventType, draft?: UiEventDraft) => { events.push({ type, draft }); } };
}

const BASE: State = {
  viewMode: "feed",
  activeSessionKey: null,
  activeBoardContainer: null,
  activeBoardDocumentId: null,
  activeCustomViewId: null,
  selectedFolderId: null,
};

describe("navigation snapshot", () => {
  it("reads only the fields that decide which screen is open", () => {
    expect(navigationSnapshot({ ...BASE, sessions: [1, 2, 3], catalog: {} } as State))
      .toEqual({
        viewMode: "feed",
        activeSessionKey: null,
        activeBoardContainerKind: null,
        activeBoardContainerId: null,
        activeBoardDocumentId: null,
        activeCustomViewId: null,
        selectedFolderId: null,
      });
  });
});

const snapshot = (patch: State) => navigationSnapshot({ ...BASE, ...patch });

function subscribed(patch: State = {}) {
  const store = fakeStore({ ...BASE, ...patch });
  const { events, track } = recorder();
  const dispose = subscribeNavigationUiEvents(store, track);
  return { store, events, dispose, before: events.length };
}

describe("navigation target", () => {
  it.each<[string, State, object]>([
    ["prefers the session when a single update changes several fields", { activeSessionKey: "s1", selectedFolderId: "f1", viewMode: "folder" }, { kind: "session", id: "s1" }],
    ["reports a folder board as a folder", { activeBoardContainer: { kind: "folder", id: "f1" }, viewMode: "folder" }, { kind: "folder", id: "f1" }],
    ["reports an opened document", { activeBoardDocumentId: "d1" }, { kind: "document", id: "d1" }],
    ["reports a custom view", { activeCustomViewId: "v1" }, { kind: "custom_view", id: "v1" }],
  ])("%s", (_name, patch, target) => {
    expect(resolveNavigationTarget(snapshot({}), snapshot(patch))).toEqual(target);
  });

  it("tracks the selected folder and ignores disconnected view modes", () => {
    expect(resolveNavigationTarget(snapshot({}), snapshot({ selectedFolderId: "f1" })))
      .toEqual({ kind: "folder", id: "f1" });
    expect(resolveNavigationTarget(snapshot({}), snapshot({ viewMode: "feed" })))
      .toBeNull();
  });

  it("sees no navigation when nothing that defines the screen moved", () => {
    expect(resolveNavigationTarget(snapshot({ activeSessionKey: "s1" }),
      snapshot({ activeSessionKey: "s1" }))).toBeNull();
  });
});

describe("initial screen", () => {
  it.each<[string, State, object]>([
    ["uses the document that was already open rather than what is under it", { activeSessionKey: "s1", activeBoardDocumentId: "d1" }, { kind: "document", id: "d1" }],
    ["uses the custom view that was already open", { activeSessionKey: "s1", activeCustomViewId: "v1" }, { kind: "custom_view", id: "v1" }],
    ["falls back to the session when no overlay is open", { activeSessionKey: "s1" }, { kind: "session", id: "s1" }],
    ["falls back to the view mode on a bare start", {}, { kind: "view", id: "feed" }],
  ])("%s", (_name, patch, target) => {
    expect(initialNavigationTarget(snapshot(patch))).toEqual(target);
  });
});

describe("navigation subscription", () => {
  it("records the screen that was already open when it starts listening", () => {
    const { events } = subscribed({ activeSessionKey: "s0" });

    expect(events).toHaveLength(1);
    expect(events[0]?.draft?.target).toEqual({ kind: "session", id: "s0" });
    expect(events[0]?.draft?.entry).toBe("url");
  });

  it("links the first move back to the screen it started from", () => {
    const { store, events } = subscribed({ activeSessionKey: "s0" });

    store.set({ activeSessionKey: "s1" });

    expect(events[1]?.draft?.from).toEqual({ kind: "session", id: "s0" });
  });

  it("records returning to the session when an open document is closed", () => {
    const { store, events, before } = subscribed({ activeSessionKey: "s1", activeBoardDocumentId: "d1" });

    store.set({ activeBoardDocumentId: null });

    expect(events).toHaveLength(before + 1);
    expect(events[before]?.draft?.target).toEqual({ kind: "session", id: "s1" });
  });

  it("records returning when a custom view is closed", () => {
    const { store, events, before } = subscribed({ activeSessionKey: "s1", activeCustomViewId: "v1" });

    store.set({ activeCustomViewId: null });

    expect(events[before]?.draft?.target).toEqual({ kind: "session", id: "s1" });
  });

  it("emits one view_open per move", () => {
    const { store, events, before } = subscribed();

    store.set({ activeSessionKey: "s1" });

    expect(events).toHaveLength(before + 1);
    expect(events[before]?.type).toBe("view_open");
    expect(events[before]?.draft?.target).toEqual({ kind: "session", id: "s1" });
  });

  it("stays silent while streamed data churns the store", () => {
    const { store, events, before } = subscribed();

    store.set({ sessions: [1] });
    store.set({ sessions: [1, 2] });
    store.set({ catalog: { sessions: {} } });
    store.set({ pendingNotifications: [{ id: "n1" }] });

    expect(events).toHaveLength(before);
  });

  it("does not repeat itself when the same screen is set again", () => {
    const { store, events, before } = subscribed();

    store.set({ activeSessionKey: "s1" });
    store.set({ activeSessionKey: "s1" });

    expect(events).toHaveLength(before + 1);
  });

  it("carries the previous screen as the origin of the next one", () => {
    const { store, events, before } = subscribed();

    store.set({ activeSessionKey: "s1" });
    store.set({ activeSessionKey: "s2" });

    expect(events[before]?.draft?.from).toEqual({ kind: "view", id: "feed" });
    expect(events[before + 1]?.draft?.from).toEqual({ kind: "session", id: "s1" });
    expect(events[before + 1]?.draft?.target).toEqual({ kind: "session", id: "s2" });
  });

  it("leaves entry unset so the collector can apply the click hint", () => {
    const { store, events, before } = subscribed();
    store.set({ activeSessionKey: "s1" });
    expect(events[before]?.draft?.entry).toBeUndefined();
  });

  it("collapses a multi field navigation into a single event", () => {
    const { store, events, before } = subscribed();

    store.set({
      activeBoardContainer: { kind: "folder", id: "f1" },
      selectedFolderId: "f1",
      viewMode: "folder",
    });

    expect(events).toHaveLength(before + 1);
    expect(events[before]?.draft?.target).toEqual({ kind: "folder", id: "f1" });
  });

  it("stops listening once disposed", () => {
    const { store, events, dispose, before } = subscribed();
    dispose();
    store.set({ activeSessionKey: "s1" });
    expect(events).toHaveLength(before);
  });
});
