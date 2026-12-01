import { createInstance } from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";
import { desktopDictionaries, resolveLanguage } from "@soulstream/i18n/src/desktop";

// The bundled app unloads when it navigates to the dashboard, so the account
// language never reaches it. It follows the system language instead.
const language = resolveLanguage(undefined, navigator.languages);

export const desktopI18n = createInstance();
void desktopI18n.use(initReactI18next).init({
  lng: language,
  fallbackLng: { en: ["ko"], default: ["en"] },
  resources: Object.fromEntries(
    Object.entries(desktopDictionaries).map(([code, translation]) => [code, { translation }]),
  ),
  interpolation: { escapeValue: false },
  initAsync: false,
});
document.documentElement.lang = language;

export function translate(key: string, values?: Record<string, unknown>): string {
  return desktopI18n.t(key, values);
}

export function useDesktopTranslation() {
  return useTranslation(undefined, { i18n: desktopI18n });
}
