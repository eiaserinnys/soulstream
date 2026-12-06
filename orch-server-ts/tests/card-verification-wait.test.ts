import { describe, expect, it } from "vitest";
import {
  formatWakeTime, parseVerificationWakeAt, verificationWaitNow,
} from "../src/cards/card_verification_wait.js";

const now = new Date("2026-11-11T00:00:00Z");

describe("verification wake time format", () => {
  it.each([
    ["no offset", "2026-11-12T09:00"],
    ["hour out of range", "2026-11-12T25:00:00+09:00"],
    ["minute out of range", "2026-11-12T09:60:00+09:00"],
    ["impossible calendar day", "2026-02-30T09:00:00+09:00"],
    ["not a date", "tomorrow"],
  ])("rejects a %s wake time format", (_label, wakeAt) => {
    expect(parseVerificationWakeAt(wakeAt)).toBeNull();
  });

  it("accepts an offset or Z time without judging whether it is in the future", () => {
    expect(parseVerificationWakeAt("2026-11-12T09:00:00Z")?.toISOString()).toBe("2026-11-12T09:00:00.000Z");
    expect(parseVerificationWakeAt("2026-11-10T23:59:59Z")).toBeInstanceOf(Date);
  });
});

describe("verification wait display", () => {
  it("formats Seoul time as HH:MM today and M월 D일 HH:MM on another day", () => {
    expect(formatWakeTime(new Date("2026-11-11T03:30:00Z"), now, "Asia/Tokyo")).toBe("12:30");
    expect(formatWakeTime(new Date("2026-11-12T00:05:00Z"), now, "Asia/Tokyo")).toBe("11월 12일 09:05");
    // 15:30Z is already the next day in Seoul.
    expect(formatWakeTime(new Date("2026-11-11T15:30:00Z"), now, "Asia/Tokyo")).toBe("11월 12일 00:30");
  });

  it("writes the board now line with turn outside and no ask", () => {
    expect(verificationWaitNow("배포 확인", new Date("2026-11-11T03:30:00Z"), now, "session-1", "Asia/Tokyo")).toEqual({
      text: "배포 확인, 12:30에 다시 확인", turn: "outside", ask: null, updatedAt: now.toISOString(), sessionId: "session-1", system: { code: "verificationWait", params: { waitingFor: "배포 확인", wakeAt: "2026-11-11T03:30:00.000Z" } },
    });
  });
});
