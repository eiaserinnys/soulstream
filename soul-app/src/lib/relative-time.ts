import { translate } from '../i18n/appI18n';

export function formatRelativeTime(
  iso: string,
  nowMs: number = Date.now(),
): string {
  return formatElapsed('cards:', iso, nowMs);
}

export function formatShortRelativeTime(
  iso: string,
  nowMs: number = Date.now(),
): string {
  return formatElapsed('app-chat:relativeTime.', iso, nowMs);
}

function formatElapsed(prefix: string, iso: string, nowMs: number): string {
  const elapsedMinutes = Math.max(
    0,
    Math.floor((nowMs - new Date(iso).getTime()) / 60_000),
  );
  if (elapsedMinutes < 1) return translate(`${prefix}justNow`);
  if (elapsedMinutes < 60) return translate(`${prefix}minutesAgo`, { count: elapsedMinutes });
  const hours = Math.floor(elapsedMinutes / 60);
  if (hours < 24) return translate(`${prefix}hoursAgo`, { count: hours });
  return translate(`${prefix}daysAgo`, { count: Math.floor(hours / 24) });
}
