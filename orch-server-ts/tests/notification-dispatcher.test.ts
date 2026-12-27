import { expect, it, vi } from "vitest";
import { NotificationDispatcher, type NotificationEvent } from "../src/notifications/notification_dispatcher.js";
import { normalizeNotificationPreferences } from "../src/notifications/notification_preferences.js";

it("applies category and folder preferences, excludes self actions, and coalesces overlapping events", async () => {
  const send = vi.fn(async () => true);
  const preferences = normalizeNotificationPreferences({ mutedFolderIds: ["muted"] });
  const dispatcher = new NotificationDispatcher({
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
  const crashed = { ...event, dedupeKey: "failed-assignee:session:42" };
  expect(await Promise.all([
    dispatcher.dispatch(crashed),
    dispatcher.dispatch({ ...crashed, kind: "card_blocked" }),
  ])).toEqual([true, false]);
  expect(send).toHaveBeenCalledExactlyOnceWith("owner@example.test", {
    title: "An alert", body: "", data: {},
  });
});
