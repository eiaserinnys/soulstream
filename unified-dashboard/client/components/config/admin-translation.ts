import { createI18n, resolveLanguage, type Language } from "@soulstream/i18n";

export type AdminTranslate = ReturnType<typeof createI18n>["t"];

export const dashboardI18n = createI18n("ko");

export function dashboardLanguage(): Language {
  return resolveLanguage(dashboardI18n.resolvedLanguage, [dashboardI18n.language]);
}

export function adminTranslation(): AdminTranslate {
  return dashboardI18n.t;
}
