import { translate } from '../i18n/appI18n';

export function formatRelativeTime(
  iso: string,
  nowMs: number = Date.now(),
): string {
  const elapsedMinutes = Math.max(
    0,
    Math.floor((nowMs - new Date(iso).getTime()) / 60_000),
  );
  if (elapsedMinutes < 1) return translate('cards:justNow');
  if (elapsedMinutes < 60) return translate('cards:minutesAgo', { count: elapsedMinutes });
  const hours = Math.floor(elapsedMinutes / 60);
  if (hours < 24) return translate('cards:hoursAgo', { count: hours });
  return translate('cards:daysAgo', { count: Math.floor(hours / 24) });
}
