import { expect, it, vi } from "vitest";
import { NotificationDispatcher, type NotificationEvent } from "../src/notifications/notification_dispatcher.js";
import { normalizeNotificationPreferences } from "../src/notifications/notification_preferences.js";

it("applies category and folder preferences, excludes self actions, and coalesces overlapping events", async () => {
  const send = vi.fn(async () => true);
  const preferences = normalizeNotificationPreferences({ mutedFolderIds: ["muted"] });
  const dispatcher = new NotificationDispatcher({
    canRead: async (_, refs) => refs.folderId !== "private",
    resolveRecipients: async () => ["Owner@example.test", "owner@example.test"],
    preferences: async () => preferences,
    folderMuted: async id => id === "globally-muted",
    render: async event => ({ ...event.copy("en"), data: event.data }),
    channels: [{ send }],
    warn: vi.fn(),
  });
  const event: NotificationEvent = {
    kind: "session_error", refs: { folderId: "visible" },
    copy: () => ({ title: "An alert", body: "" }), data: {},
  };
  expect(await dispatcher.dispatch({ ...event, actorEmail: "Owner@example.test" })).toBe(false);
  expect(await dispatcher.dispatch({ ...event, refs: { folderId: "muted" } })).toBe(false);
  expect(await dispatcher.dispatch({ ...event, refs: { folderId: "globally-muted" } })).toBe(false);
  expect(await dispatcher.dispatch({ ...event, kind: "session_complete" })).toBe(false);
  expect(await dispatcher.dispatch({ ...event, kind: "activity_update" })).toBe(false);
  for (const kind of ["card_question", "session_error"] as const) {
    expect(await dispatcher.dispatch({ ...event, kind, refs: { folderId: "private" } })).toBe(false);
  }
  const crashed = { ...event, dedupeKey: "failed-assignee:session:42" };
  expect(await Promise.all([
    dispatcher.dispatch(crashed),
    dispatcher.dispatch({ ...crashed, kind: "card_blocked" }),
  ])).toEqual([true, false]);
  expect(send).toHaveBeenCalledExactlyOnceWith("owner@example.test", {
    title: "An alert", body: "", data: {},
  });
});

it("always delivers admin audit failures when the errors category is off", async () => {
  const send = vi.fn(async () => true);
  const dispatcher = new NotificationDispatcher({
    canRead: async () => true,
    resolveRecipients: async () => ["admin@example.test"],
    preferences: async () => normalizeNotificationPreferences({ categories: { errors_and_auth: false } }),
    folderMuted: async () => false,
    render: async event => ({ ...event.copy("en"), data: event.data }),
    channels: [{ send }],
    warn: vi.fn(),
  });
  const event = { refs: {}, data: {}, copy: () => ({ title: "Alert", body: "" }) };
  expect(await dispatcher.dispatch({ ...event, kind: "claude_account_relogin" })).toBe(false);
  expect(await dispatcher.dispatch({ ...event, kind: "audit_write_failed" })).toBe(true);
  expect(send).toHaveBeenCalledOnce();
});
