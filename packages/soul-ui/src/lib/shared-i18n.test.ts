import { describe, expect, it } from "vitest";
import { createI18n } from "@soulstream/i18n";
import { actionFailureMessage } from "./action-failure";
import { formatRateLimitNotice } from "./rate-limit-notice";
import { formatTurnUsageCaptionTitle } from "./turn-usage-format";
import { formatUsageResetCountdown } from "./usage-summary";
import { formatUsageStatsPeriodLabel } from "./usage-stats-format";
import { agendaKindLabel } from "./pas-report-thread-core";
import { cardStatusLabel } from "../cards/card-display";

const ko = createI18n("ko").t;
const en = createI18n("en").t;
const ja = createI18n("ja").t;

describe("shared display translations", () => {
  it("formats failures in the supplied language", () => {
    expect(actionFailureMessage("interrupt", { status: 409 }, en)).toMatch(/no.*(work|task)/i);
    expect(actionFailureMessage("interrupt", { status: 409 }, ko)).toBe("멈출 작업이 없습니다. 이미 끝난 세션일 수 있습니다.");
    expect(actionFailureMessage("interrupt", { status: 409 }, ja)).not.toMatch(/[가-힣]/);
  });
  it("formats rate limits, usage captions and remaining time in English", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const notice = formatRateLimitNotice("Stopped", "five_hour", "2026-01-01T02:00:00Z", now, "en-US", en);
    expect(notice).toMatch(/remaining/i);
    expect(notice).not.toMatch(/[가-힣]/);
    expect(formatTurnUsageCaptionTitle({ percent: 32.6 }, "en-US", en)).toMatch(/context/i);
    expect(formatUsageResetCountdown(now / 1000 + 7200, now, false, en)).toMatch(/2\s*hours?/i);
    expect(formatUsageStatsPeriodLabel("month", "2026-01-01", "2026-02-01", "en-US", en)).toMatch(/January/i);
    expect(formatUsageResetCountdown(now / 1000 + 7200, now, false, ko)).toBe("2시간");
  });
  it("formats rate limits and usage captions in Japanese without Korean", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const notice = formatRateLimitNotice("Stopped", "five_hour", "2026-01-01T02:00:00Z", now, "ja-JP", ja);
    expect(notice).toContain("残り2時間");
    expect(notice).not.toMatch(/[가-힣]/);
    expect(formatTurnUsageCaptionTitle({ percent: 32.6 }, "ja-JP", ja)).toBe("コンテキスト 32.6%");
  });
  it("uses the existing card and agenda dictionaries", () => {
    expect(cardStatusLabel({ status: "running", blockedKind: null }, en)).toBe("Running");
    expect(agendaKindLabel("question", en)).toBe("Question");
  });
});

it("distinguishes expired sign-ins from other blocked cards", () => {
  const card = { status: "blocked", blockedKind: "no_report" } as const;
  expect(cardStatusLabel(card, en)).toBe("Blocked");
  const now = { text: "", turn: "outside", ask: null, sessionId: null, updatedAt: "", system: { code: "authWait" } } as const;
  expect(cardStatusLabel({ ...card, now }, en)).toBe("Waiting for sign-in");
});
