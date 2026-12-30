import { dateTimeWithSecondsOptions } from "@soulstream/i18n";
import { ProcessViewApiError, type RecurringFacadeItem } from "../../lib/process-view-api";
import { recurringScheduleFromExpressions } from "../../lib/recurring-schedule";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type ProcessErrorInfo = { status: number; detail: string };

const PREFIX = "automation.processControl";

export function processErrorInfo(error: unknown): ProcessErrorInfo {
  if (error instanceof ProcessViewApiError) return { status: error.status, detail: error.detail };
  if (error instanceof Error) return { status: 0, detail: error.message };
  return { status: 0, detail: String(error) };
}

export function processErrorText(t: Translate, info: ProcessErrorInfo | null): string {
  if (!info) return t(`${PREFIX}.errors.unknown`);
  const detail = info.detail.trim();
  if (/[가-힣]/.test(detail)) return detail;
  const lower = detail.toLowerCase();
  if (info.status === 409 || lower.includes("conflict")) return t(`${PREFIX}.errors.conflict`);
  if (info.status === 404 || lower.includes("not found")) return t(`${PREFIX}.errors.notFound`);
  if (info.status === 403 || lower.includes("forbidden")) return t(`${PREFIX}.errors.forbidden`);
  if (info.status === 422 || lower.includes("validation")) return t(`${PREFIX}.errors.validation`);
  if (info.status === 0 || lower.includes("fetch") || lower.includes("network")) return t(`${PREFIX}.errors.network`);
  if (info.status >= 500) return t(`${PREFIX}.errors.server`);
  if (!detail || /^http \d+$/.test(lower)) return t(`${PREFIX}.errors.unknown`);
  return t(`${PREFIX}.errors.generic`);
}

function localeTag(locale: string | undefined): string {
  if (!locale) return "ko";
  if (locale === "zh-Hans") return "zh-CN";
  return locale;
}

function formatTime(value: string, locale: string | undefined, t: Translate): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t(`${PREFIX}.facade.scheduleUnknown`);
  return date.toLocaleString(localeTag(locale), dateTimeWithSecondsOptions());
}

function weekdayNames(days: readonly number[], locale: string | undefined): string {
  const formatter = new Intl.DateTimeFormat(localeTag(locale), { weekday: "short", timeZone: "UTC" });
  return days.map(day => formatter.format(new Date(Date.UTC(2026, 0, 4 + day)))).join(", ");
}

function cronExpressions(summary: string): string[] {
  const withoutZone = summary.replace(/\s+\([^()]+\)\s*$/, "");
  return withoutZone.split(/,\s+/).map(part => part.trim()).filter(Boolean);
}

export function formatRecurringSchedule(
  t: Translate,
  locale: string | undefined,
  item: Pick<RecurringFacadeItem, "scheduleKind" | "scheduleSummary">,
  eventRepeat?: boolean,
): string {
  if (item.scheduleKind === "once") {
    if (!item.scheduleSummary) return t(`${PREFIX}.facade.scheduleUnknown`);
    return t("jobs.recurring.onceAt", { time: formatTime(item.scheduleSummary, locale, t) });
  }
  if (item.scheduleKind === "event") {
    const match = /^node_connected\s*\((.+)\)$/.exec(item.scheduleSummary.trim());
    if (!match) return t(`${PREFIX}.facade.scheduleEvent`);
    const node = match[1]!.trim();
    if (eventRepeat === undefined) return t(`${PREFIX}.facade.scheduleEventConnection`, { node });
    return t("jobs.recurring.connectionTrigger", {
      node,
      frequency: eventRepeat ? t("jobs.recurring.everyConnection") : t("jobs.schedule.once"),
    });
  }
  const schedule = recurringScheduleFromExpressions(cronExpressions(item.scheduleSummary));
  const times = schedule.times.join(", ");
  if (schedule.mode === "daily") return `${t("jobs.schedule.daily")} ${times}`;
  if (schedule.mode === "weekdays") return `${t("jobs.schedule.weekdays")} ${times}`;
  if (schedule.mode === "weekly") {
    return t(`${PREFIX}.facade.scheduleWeekly`, { weekdays: weekdayNames(schedule.weekdays, locale), times });
  }
  if (schedule.mode === "monthly") {
    return t(`${PREFIX}.facade.scheduleMonthly`, { days: schedule.monthDays.join(", "), times });
  }
  return t("jobs.schedule.advanced");
}
