import koCards from "./locales/ko/cards.json";
import { common as koUiCommon } from "./locales/ko/ui.json";
import enCards from "./locales/en/cards.json";
import { common as enUiCommon } from "./locales/en/ui.json";
import jaCards from "./locales/ja/cards.json";
import { common as jaUiCommon } from "./locales/ja/ui.json";
import zhHansCards from "./locales/zh-Hans/cards.json";
import { common as zhHansUiCommon } from "./locales/zh-Hans/ui.json";

export * from "./languages";

/** The ChatGPT card widget: the cards namespace and the ui keys its components fall back to. */
export const widgetDictionaries = {
  ko: { cards: koCards, ui: { common: koUiCommon } },
  en: { cards: enCards, ui: { common: enUiCommon } },
  ja: { cards: jaCards, ui: { common: jaUiCommon } },
  "zh-Hans": { cards: zhHansCards, ui: { common: zhHansUiCommon } },
};
