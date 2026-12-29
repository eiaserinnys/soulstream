/** @vitest-environment happy-dom */

import { beforeEach, describe, expect, it } from "vitest";

import {
  persistentSessionDevicePreferenceKey,
  readPersistentSessionDevicePreferences,
  setPersistentSessionLastSessionId,
  setPersistentSessionShowWeeklyUsage,
  setPersistentSessionStartScreen,
  setPersistentSessionWeeklyUsageNodeSelection,
} from "./persistent-session-device-preferences";

const EMAIL = "Admin@Example.com";
const KEY = "soulstream-pas-device:admin@example.com";

function storeLegacy(value: Record<string, unknown>): void {
  localStorage.setItem(KEY, JSON.stringify(value));
}

describe("persistent session device preferences", () => {
  beforeEach(() => localStorage.clear());

  it("normalizes the email and stores device-specific PAS choices", () => {
    expect(persistentSessionDevicePreferenceKey("  Admin@Example.com ")).toBe(KEY);
    expect(readPersistentSessionDevicePreferences(EMAIL)).toEqual({
      startScreen: "pas",
      lastSessionId: null,
      showWeeklyUsage: false,
      weeklyUsageNodeSelection: null,
    });

    setPersistentSessionStartScreen(EMAIL, "board");
    setPersistentSessionLastSessionId(EMAIL, "session-42");
    setPersistentSessionShowWeeklyUsage(EMAIL, true);

    expect(localStorage.getItem(KEY)).toBe(JSON.stringify({ startScreen: "board", lastSessionId: "session-42", showWeeklyUsage: true, weeklyUsageNodeSelection: null }));
    expect(readPersistentSessionDevicePreferences("admin@example.com")).toEqual({
      startScreen: "board",
      lastSessionId: "session-42",
      showWeeklyUsage: true,
      weeklyUsageNodeSelection: null,
    });
  });

  it("migrates the legacy openOnStart choice at read time", () => {
    storeLegacy({ openOnStart: true });
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("pas");

    storeLegacy({ openOnStart: false });
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("board");

    storeLegacy({ lastSessionId: "session-1" });
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("pas");
  });

  it("keeps the new start screen value when it is stored and read again", () => {
    setPersistentSessionStartScreen(EMAIL, "constellation");
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("constellation");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toEqual({
      startScreen: "constellation",
      lastSessionId: null,
      showWeeklyUsage: false,
      weeklyUsageNodeSelection: null,
    });

    setPersistentSessionLastSessionId(EMAIL, "session-2");
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("constellation");
  });

  it("prefers a valid start screen over the legacy flag and ignores unknown values", () => {
    storeLegacy({ startScreen: "constellation", openOnStart: false });
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("constellation");

    storeLegacy({ startScreen: "unknown", openOnStart: false });
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("board");

    storeLegacy({ startScreen: "unknown" });
    expect(readPersistentSessionDevicePreferences(EMAIL).startScreen).toBe("pas");
  });

  it("keeps the default values when stored JSON cannot provide the preference fields", () => {
    localStorage.setItem(KEY, "not-json");
    expect(readPersistentSessionDevicePreferences(EMAIL)).toEqual({
      startScreen: "pas",
      lastSessionId: null,
      showWeeklyUsage: false,
      weeklyUsageNodeSelection: null,
    });
  });

  it("persists a selected summary node without replacing other device preferences or another account", () => {
    setPersistentSessionStartScreen(EMAIL, "pas");
    setPersistentSessionLastSessionId(EMAIL, "session-42");
    setPersistentSessionShowWeeklyUsage(EMAIL, true);

    setPersistentSessionWeeklyUsageNodeSelection(EMAIL, {
      configuredNodeId: "node-a",
      selectedNodeId: "node-c",
    });

    expect(readPersistentSessionDevicePreferences("admin@example.com")).toEqual({
      startScreen: "pas",
      lastSessionId: "session-42",
      showWeeklyUsage: true,
      weeklyUsageNodeSelection: { configuredNodeId: "node-a", selectedNodeId: "node-c" },
    });
    expect(readPersistentSessionDevicePreferences("other@example.com").weeklyUsageNodeSelection).toBeNull();
  });
});
