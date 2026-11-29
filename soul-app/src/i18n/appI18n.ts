import AsyncStorage from '@react-native-async-storage/async-storage';
import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { decodeAuthJwt } from '../auth/jwt-payload';
import { useAuthStore } from '../store/authStore';
import { appDictionaries, clock24Options, intlLocale, isLanguage, resolveLanguage, type Language } from '../../../packages/i18n/src/app';

const accountLanguageKey = 'last-account-language';
const deviceLocale = Intl.DateTimeFormat().resolvedOptions().locale;
let languageRevision = 0;

export const appI18n = createInstance();
void appI18n.use(initReactI18next).init({
  lng: resolveLanguage(undefined, [deviceLocale]),
  fallbackLng: { en: ['ko'], default: ['en'] },
  resources: appDictionaries,
  defaultNS: 'app-shell',
  interpolation: { escapeValue: false },
  initAsync: false,
});

export function getAppLanguage(): Language {
  return resolveLanguage(appI18n.language, [deviceLocale]);
}

export function getAppLocale(): string {
  return intlLocale(getAppLanguage());
}

export function formatAppDateTime(date: Date, timeZone?: string): string {
  return date.toLocaleString(getAppLocale(), {
    year: 'numeric', month: 'numeric', day: 'numeric',
    ...clock24Options, second: '2-digit', timeZone,
  });
}

export function translate(key: string, values?: Record<string, unknown>): string {
  return appI18n.t(key, values);
}

export function applyLanguage(language: Language): void {
  void appI18n.changeLanguage(language);
}

export async function restoreAccountLanguage(): Promise<void> {
  const revision = languageRevision;
  const stored = await AsyncStorage.getItem(accountLanguageKey).catch(() => null);
  if (revision === languageRevision) applyLanguage(resolveLanguage(stored, [deviceLocale]));
}

export function applyAccountLanguage(language: unknown): void {
  ++languageRevision;
  applyLanguage(resolveLanguage(language, [deviceLocale]));
  const write = isLanguage(language)
    ? AsyncStorage.setItem(accountLanguageKey, language)
    : AsyncStorage.removeItem(accountLanguageKey);
  void write.catch(() => undefined);
}

useAuthStore.subscribe(({ jwt }, previous) => {
  if (!previous.jwt || previous.jwt === jwt) return;
  const previousEmail = decodeAuthJwt(previous.jwt)?.email;
  if (jwt && previousEmail && previousEmail === decodeAuthJwt(jwt)?.email) return;
  applyAccountLanguage(undefined);
});

export function getLanguageRevision(): number {
  return languageRevision;
}

export async function saveAccountLanguage(
  language: Language,
  save: () => Promise<void>,
  isCurrent: () => boolean,
): Promise<void> {
  const previous = getAppLanguage();
  const revision = ++languageRevision;
  applyLanguage(language);
  try {
    await save();
    if (revision === languageRevision && isCurrent()) applyAccountLanguage(language);
  } catch (error) {
    if (revision === languageRevision) applyLanguage(previous);
    if (isCurrent()) throw error;
  }
}
