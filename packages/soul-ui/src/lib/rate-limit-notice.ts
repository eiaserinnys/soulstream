import { clock24Options, type Translate } from "../../../i18n/src/languages";

const kstOptions = {
  timeZone: "Asia/Seoul",
  month: "short",
  day: "numeric",
  ...clock24Options,
} satisfies Intl.DateTimeFormatOptions;

export function formatRateLimitNotice(
  message: string,
  rateLimitType: string | undefined,
  resetsAt: string | undefined,
  nowMs: number,
  locale: string,
  t: Translate,
): string {
  const details: string[] = [];
  const limitLabel = getLimitLabel(rateLimitType, t);
  if (limitLabel) details.push(limitLabel);

  const resetMs = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt);
  if (Number.isFinite(resetMs)) {
    details.push(t("shared.rateLimit.resetAt", { time: `${new Intl.DateTimeFormat(locale, kstOptions).format(resetMs)} KST` }));
    details.push(formatRemaining(resetMs - nowMs, t));
  }

  return details.length === 0
    ? message
    : `${message}\n\n${details.join(" · ")}`;
}

function getLimitLabel(rateLimitType: string | undefined, t: Translate): string | undefined {
  if (rateLimitType === "five_hour") return t("shared.rateLimit.fiveHour");
  if (rateLimitType === "seven_day" || rateLimitType?.startsWith("seven_day_")) {
    return t("shared.rateLimit.weekly");
  }
  return undefined;
}

function formatRemaining(deltaMs: number, t: Translate): string {
  if (deltaMs <= 0) return t("shared.rateLimit.alreadyReset");
  const totalMinutes = Math.ceil(deltaMs / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts = days > 0
    ? [["day", days], ["hour", hours]] as const
    : hours > 0
      ? [["hour", hours], ["minute", minutes]] as const
      : [["minute", minutes]] as const;
  const duration = parts
    .filter(([, count], index) => index === 0 || count > 0)
    .map(([unit, count]) => t(`shared.duration.${unit}`, { count }))
    .join(" ");
  return t("shared.rateLimit.remaining", { duration });
}
