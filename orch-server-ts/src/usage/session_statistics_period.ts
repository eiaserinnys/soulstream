import type {
  UsageStatsQuery,
  UsageStatsRange,
} from "@soulstream/wire-schema/session-statistics";

import { zonedDate, zonedMidnight } from "./system_timezone.js";

export type SessionStatisticsPeriod = {
  range: UsageStatsRange;
  recordedAtFrom: string;
  recordedAtBefore: string;
  empty: boolean;
};

export type SessionStatisticsDayRange = {
  recordedAtFrom: string;
  recordedAtBefore: string;
};

export function resolveSessionStatisticsPeriod(
  query: UsageStatsQuery,
  asOf: string,
  authorizedEarliest: string | null,
  timezone: string = "UTC",
): SessionStatisticsPeriod {
  const asOfDate = parseOffsetTimestamp(asOf, "asOf");
  const today = zonedDate(asOfDate, timezone);
  const tomorrow = addDays(today, 1);
  const anchor = parseCalendarDate(query.anchor, "anchor");

  let since: string;
  let until: string;
  let bucket: UsageStatsRange["bucket"];
  if (query.period === "week") {
    const weekday = calendarDayOfWeek(anchor);
    since = addDays(anchor, -((weekday + 6) % 7));
    until = addDays(since, 7);
    bucket = "day";
  } else if (query.period === "month") {
    since = `${anchor.slice(0, 7)}-01`;
    until = addMonths(since, 1);
    bucket = "day";
  } else {
    const earliest = authorizedEarliest === null
      ? null
      : zonedDate(parseOffsetTimestamp(authorizedEarliest, "authorizedEarliest"), timezone);
    since = earliest ?? today;
    until = tomorrow;
    bucket = "month";
  }

  const effectiveUntil = minDate(until, tomorrow);
  const effectiveUntilClamped = effectiveUntil < since ? since : effectiveUntil;
  const range: UsageStatsRange = {
    period: query.period,
    since,
    until,
    effective_until: effectiveUntilClamped,
    timezone,
    bucket,
  };
  const recordedAtFrom = zonedMidnight(since, timezone).toISOString();
  const recordedAtBefore = minTimestamp(zonedMidnight(until, timezone), asOfDate).toISOString();

  return {
    range,
    recordedAtFrom,
    recordedAtBefore,
    empty: effectiveUntilClamped <= since || Date.parse(recordedAtFrom) >= Date.parse(recordedAtBefore),
  };
}

export function resolveSessionStatisticsDay(
  date: string,
  range: UsageStatsRange,
  asOf: string,
): SessionStatisticsDayRange {
  const selectedDate = parseCalendarDate(date, "day");
  const rangeSince = parseCalendarDate(range.since, "range.since");
  const rangeUntil = parseCalendarDate(range.effective_until, "range.effective_until");
  if (selectedDate < rangeSince || selectedDate >= rangeUntil) {
    throw new Error("session statistics day is outside the selected period");
  }

  const asOfDate = parseOffsetTimestamp(asOf, "asOf");
  const dayStart = zonedMidnight(selectedDate, range.timezone);
  const dayEnd = zonedMidnight(addDays(selectedDate, 1), range.timezone);
  return {
    recordedAtFrom: dayStart.toISOString(),
    recordedAtBefore: minTimestamp(dayEnd, asOfDate).toISOString(),
  };
}

export function parseOffsetTimestamp(value: string, label: string): Date {
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new Error(`session statistics ${label} must include a UTC offset`);
  }
  const timestamp = new Date(value);
  if (!Number.isFinite(timestamp.getTime())) {
    throw new Error(`session statistics ${label} is invalid`);
  }
  return timestamp;
}

function parseCalendarDate(value: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`session statistics ${label} must be YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`session statistics ${label} is invalid`);
  }
  return value;
}

function calendarDayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function addMonths(date: string, months: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
}

function minDate(left: string, right: string): string {
  return left < right ? left : right;
}

function minTimestamp(left: Date, right: Date): Date {
  return left.getTime() <= right.getTime() ? left : right;
}

/** Internal day seed; the public period union remains unchanged. */
export function resolveSessionStatisticsDateSlice(date: string, asOf: string, timezone: string = "UTC"): SessionStatisticsDayRange {
  const selected = parseCalendarDate(date, "day");
  const end = zonedMidnight(addDays(selected, 1), timezone);
  return {
    recordedAtFrom: zonedMidnight(selected, timezone).toISOString(),
    recordedAtBefore: minTimestamp(end, parseOffsetTimestamp(asOf, "asOf")).toISOString(),
  };
}
