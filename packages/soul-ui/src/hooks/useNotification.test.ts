/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionNotice } from "@soulstream/wire-schema/session-feed-contract";

import { useDashboardStore } from "../stores/dashboard-store";
import { registerBrowserNoticeOpener } from "./browser-notices";
import { useNotification } from "./useNotification";

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static requestPermission = vi.fn(async () => "granted" as NotificationPermission);
  static instances: FakeNotification[] = [];
  onclick: ((event: Event) => void) | null = null;
  close = vi.fn();
  constructor(public title: string, public options: NotificationOptions) {
    FakeNotification.instances.push(this);
  }
}

const notice: SessionNotice = {
  id: "session-1:7",
  sourceEventId: 7,
  sessionId: "session-1",
  kind: "terminal",
  title: "세션 완료",
  body: "대상 세션이 완료됐습니다.",
  createdAt: "2026-12-13T00:00:00Z",
};

let host: HTMLDivElement;
let root: Root;
let focus: ReturnType<typeof vi.fn>;

function Harness() {
  useNotification(true, " User@example.test ");
  return null;
}

async function showQueuedNotice() {
  useDashboardStore.setState({ pendingNotifications: [notice] });
  await act(async () => root.render(createElement(Harness)));
  expect(FakeNotification.instances).toHaveLength(1);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  FakeNotification.instances = [];
  FakeNotification.permission = "granted";
  vi.stubGlobal("Notification", FakeNotification);
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  focus = vi.fn();
  Object.defineProperty(window, "focus", { configurable: true, value: focus });
  useDashboardStore.getState().reset();
  useDashboardStore.setState({ pendingNotifications: [], activeSessionKey: null });
  window.history.replaceState(null, "", "/");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (document as { hidden?: boolean }).hidden;
  delete (window as { focus?: unknown }).focus;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

it("focuses the window and keeps the screen when no screen registered an opener", async () => {
  await showQueuedNotice();
  await act(async () => FakeNotification.instances[0].onclick?.({} as Event));
  expect(focus).toHaveBeenCalledTimes(1);
  expect(window.location.pathname).toBe("/");
  expect(useDashboardStore.getState().activeSessionKey).toBeNull();
});

it("hands the target session to the opener registered by the mounted screen", async () => {
  const open = vi.fn();
  const unregister = registerBrowserNoticeOpener(open);
  await showQueuedNotice();
  await act(async () => FakeNotification.instances[0].onclick?.({} as Event));
  expect(open).toHaveBeenCalledWith({ sessionId: "session-1" });
  expect(focus).toHaveBeenCalledTimes(1);
  unregister();
});

it("only opens live card alerts and respects permission and device settings", async () => {
  const { receiveBrowserAlert } = await import("./browser-notices");
  const open = vi.fn();
  const unregister = registerBrowserNoticeOpener(open);
  const frame = JSON.stringify({ id: "live", title: "Question", body: "Ready?", data: { cardId: "c", questionId: "q" } });
  try {
    FakeNotification.permission = "default";
    await act(async () => root.render(createElement(Harness)));
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    receiveBrowserAlert(frame.replace("live", "permission"));
    FakeNotification.permission = "granted";
    const feed = { ...notice, feedOnly: true };
    await act(async () => { useDashboardStore.setState({ pendingNotifications: [feed] }); });
    localStorage.setItem("soulstream-notifications-device:user@example.test", '{"browserEnabled":false}');
    receiveBrowserAlert(frame.replace("live", "disabled"));
    expect(FakeNotification.instances).toHaveLength(0);
    localStorage.setItem("soulstream-notifications-device:user@example.test", '{"silent":true}');
    receiveBrowserAlert(frame);
    receiveBrowserAlert(frame);
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0].options.silent).toBe(true);
    FakeNotification.instances[0].onclick?.({} as Event);
    expect(open).toHaveBeenCalledWith({ cardId: "c", questionId: "q" });
  } finally {
    unregister();
    localStorage.removeItem("soulstream-notifications-device:user@example.test");
  }
});
