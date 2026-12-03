/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it } from "vitest";

import {
  cardAssigneeSessionToOpen,
  setOpenCardAssigneeChat,
  persistentSessionDevicePreferenceKey,
  readPersistentSessionDevicePreferences,
  setPersistentSessionLastSessionId,
  setPersistentSessionOpenOnStart,
  setPersistentSessionShowWeeklyUsage,
  setPersistentSessionWeeklyUsageNodeSelection,
} from "./persistent-session-device-preferences";

describe("persistent session device preferences", () => {
  beforeEach(() => localStorage.clear());

  it("selects a session only for an enabled device and a present email", () => {
    const card = {assigneeKind: "session" as const, assigneeSessionId: "assigned"};
    expect(cardAssigneeSessionToOpen(card, "test@example.com")).toBeNull();
    setOpenCardAssigneeChat("test@example.com", true);
    expect(cardAssigneeSessionToOpen(card, "test@example.com")).toBe("assigned");
    expect(cardAssigneeSessionToOpen(card, " ")).toBeNull();
    expect(cardAssigneeSessionToOpen({...card, assigneeKind: "agent"}, "test@example.com")).toBeNull();
  });

  it("normalizes the email and stores device-specific PAS choices", () => {
    expect(persistentSessionDevicePreferenceKey("  Admin@Example.com ")).toBe("soulstream-pas-device:admin@example.com");
    expect(readPersistentSessionDevicePreferences("Admin@Example.com")).toEqual({
      openCardAssigneeChat: false,
      openOnStart: true,
      lastSessionId: null,
      showWeeklyUsage: false,
      weeklyUsageNodeSelection: null,
    });

    setPersistentSessionOpenOnStart("Admin@Example.com", false);
    setPersistentSessionLastSessionId("Admin@Example.com", "session-42");
    setPersistentSessionShowWeeklyUsage("Admin@Example.com", true);

    expect(localStorage.getItem("soulstream-pas-device:admin@example.com")).toBe(JSON.stringify({ openCardAssigneeChat: false, openOnStart: false, lastSessionId: "session-42", showWeeklyUsage: true, weeklyUsageNodeSelection: null }));
    expect(readPersistentSessionDevicePreferences("admin@example.com")).toEqual({
      openCardAssigneeChat: false,
      openOnStart: false,
      lastSessionId: "session-42",
      showWeeklyUsage: true,
      weeklyUsageNodeSelection: null,
    });
  });

  it("opens the PAS window on start by default and keeps a saved false", () => {
    expect(readPersistentSessionDevicePreferences("fresh@example.com").openOnStart).toBe(true);
    setPersistentSessionLastSessionId("fresh@example.com", "session-1");
    expect(readPersistentSessionDevicePreferences("fresh@example.com").openOnStart).toBe(true);
    setPersistentSessionOpenOnStart("fresh@example.com", false);
    expect(readPersistentSessionDevicePreferences("fresh@example.com").openOnStart).toBe(false);
    setPersistentSessionLastSessionId("fresh@example.com", "session-2");
    expect(readPersistentSessionDevicePreferences("fresh@example.com").openOnStart).toBe(false);
  });

  it("keeps the default values when stored JSON cannot provide the preference fields", () => {
    localStorage.setItem("soulstream-pas-device:admin@example.com", "not-json");
    expect(readPersistentSessionDevicePreferences("admin@example.com")).toEqual({
      openCardAssigneeChat: false,
      openOnStart: true,
      lastSessionId: null,
      showWeeklyUsage: false,
      weeklyUsageNodeSelection: null,
    });
  });

  it("persists a selected summary node without replacing other device preferences or another account", () => {
    setPersistentSessionOpenOnStart("Admin@Example.com", true);
    setPersistentSessionLastSessionId("Admin@Example.com", "session-42");
    setPersistentSessionShowWeeklyUsage("Admin@Example.com", true);

    setPersistentSessionWeeklyUsageNodeSelection("Admin@Example.com", {
      configuredNodeId: "node-a",
      selectedNodeId: "node-c",
    });

    expect(readPersistentSessionDevicePreferences("admin@example.com")).toEqual({
      openCardAssigneeChat: false,
      openOnStart: true,
      lastSessionId: "session-42",
      showWeeklyUsage: true,
      weeklyUsageNodeSelection: { configuredNodeId: "node-a", selectedNodeId: "node-c" },
    });
    expect(readPersistentSessionDevicePreferences("other@example.com").weeklyUsageNodeSelection).toBeNull();
  });
});
