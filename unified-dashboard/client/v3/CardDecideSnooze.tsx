import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { clockOptions, type Translate } from "@soulstream/i18n";
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "@seosoyoung/soul-ui";
import { snoozeOptions } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";

export type CardDecideSnoozeControl = {
  until: string | null | undefined;
  menuOpen?: boolean;
  onMenuOpenChange?(open: boolean): void;
  onChange(until: string | null): void;
};

export function formatSnoozeTime(at: number, now: number, t: Translate, locale: string): string {
  const target = new Date(at), today = new Date(now);
  const dayOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((dayOf(target) - dayOf(today)) / 86_400_000);
  const options: Intl.DateTimeFormatOptions = clockOptions();
  if (diffDays > 1) Object.assign(options, { month: "numeric", day: "numeric" });
  const time = target.toLocaleString(locale, options);
  return diffDays === 1 ? t("cards.tomorrowAt", { time }) : time;
}

export function CardDecideSnooze({ snooze, busy }: { snooze: CardDecideSnoozeControl; busy: boolean }) {
  const { t, i18n } = useTranslation();
  const { onMenuOpenChange } = snooze;
  useEffect(() => () => onMenuOpenChange?.(false), [onMenuOpenChange]);
  const now = Date.now();
  const until = snooze.until ? Date.parse(snooze.until) : 0;
  if (until > now) return <span className="v3-card-decide-group">
    <span className="v3-card-decide-state">{t("cards.snoozedUntil", { time: formatSnoozeTime(until, now, t, i18n.language) })}</span>
    <Button variant="outline" data-card-snooze disabled={busy} onClick={() => snooze.onChange(null)}>{t("cards.unsnooze")}</Button>
  </span>;
  return <Menu open={snooze.menuOpen} onOpenChange={onMenuOpenChange}>
    <MenuTrigger disabled={busy} render={<Button variant="outline" data-card-snooze />}>{t("cards.snooze")}<ChevronDown aria-hidden="true" /></MenuTrigger>
    <MenuPopup side="top" align="end" aria-label={t("cards.snoozeDuration")} aria-labelledby={undefined}>
      {snoozeOptions(new Date(now)).map(option => <MenuItem key={option.id} onClick={() => snooze.onChange(new Date(option.at).toISOString())}>
        {t(`cards.snoozeOption.${option.id}`)}
      </MenuItem>)}
    </MenuPopup>
  </Menu>;
}
