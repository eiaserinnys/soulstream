import { clockOptions } from "@soulstream/i18n";

export function formatTime(value: string, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(locale, clockOptions());
}
