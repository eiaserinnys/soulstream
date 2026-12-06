import type { SessionStatisticsReadResult } from "./session_statistics_types.js";
import { zonedDate } from "./system_timezone.js";

const cache = new Map<string, string | null>();

export function clearSessionStatisticsDateCache(): void { cache.clear(); }

export function sessionStatisticsDate(value: string | null, timezone: string): string | null {
  if (value === null) return null;
  const key = `${timezone}|${value}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const timestamp = Date.parse(value);
  const date = Number.isFinite(timestamp) ? zonedDate(new Date(timestamp), timezone) : null;
  cache.set(key, date);
  if (cache.size > 100_000) cache.clear();
  return date;
}

export function sessionStatisticsDateMatches(value: string | null, filter: string | undefined, timezone: string): boolean {
  const date = sessionStatisticsDate(value, timezone);
  return filter === undefined || (filter.length === 7 ? date?.startsWith(filter) === true : date === filter);
}

export function sessionStatisticsInPeriod(read: SessionStatisticsReadResult, timestamp: string | null): boolean {
  const date = sessionStatisticsDate(timestamp, read.range.timezone);
  return date !== null && read.range.since <= date && date < read.range.effective_until;
}
