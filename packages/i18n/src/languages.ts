export const supportedLanguages = [
  { code: "ko", name: "한국어" }, // i18n-ignore: Language names are shown in their own language.
  { code: "en", name: "English" },
  { code: "ja", name: "日本語" },
  { code: "zh-Hans", name: "简体中文" },
] as const;
export type Language = typeof supportedLanguages[number]["code"];
export type Translate = (key: string, options?: Record<string, unknown>) => string;

export function isLanguage(value: unknown): value is Language {
  return supportedLanguages.some(({ code }) => code === value);
}

export function resolveLanguage(account: unknown, browser: readonly string[]): Language {
  if (isLanguage(account)) return account;
  for (const language of browser) {
    const tag = language.toLowerCase();
    const base = tag.split("-")[0];
    if (base === "ko" || base === "en" || base === "ja") return base;
    if (tag === "zh" || tag === "zh-cn" || tag === "zh-sg" || tag === "zh-hans" || tag.startsWith("zh-hans-")) {
      return "zh-Hans";
    }
  }
  return "en";
}

const intlLocales = {
  ko: "ko-KR",
  en: "en-US",
  ja: "ja-JP",
  "zh-Hans": "zh-Hans-CN",
} satisfies Record<Language, string>;

export function intlLocale(language: Language): string {
  return intlLocales[language];
}

export const clock24Options = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const satisfies Intl.DateTimeFormatOptions;
