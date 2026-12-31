import zhHansShared from "./locales/zh-Hans/shared.json";
import jaShared from "./locales/ja/shared.json";
import enShared from "./locales/en/shared.json";
import koShared from "./locales/ko/shared.json";
import { clock24Options, type Language } from "./languages";
import { createInstance, type i18n } from "i18next";
import koAuth from "./locales/ko/auth.json";
import koSettings from "./locales/ko/settings.json";
import koUi from "./locales/ko/ui.json";
import koAgents from "./locales/ko/agents.json";
import koMcp from "./locales/ko/mcp.json";
import koAccounts from "./locales/ko/accounts.json";
import koWebhooks from "./locales/ko/webhooks.json";
import koJobs from "./locales/ko/jobs.json";
import koAdmin from "./locales/ko/admin.json";
import koCards from "./locales/ko/cards.json";
import koFolders from "./locales/ko/folders.json";
import koPersistent from "./locales/ko/persistent.json";
import koSessions from "./locales/ko/sessions.json";
import koAutomation from "./locales/ko/automation.json";
import enAuth from "./locales/en/auth.json";
import enSettings from "./locales/en/settings.json";
import enUi from "./locales/en/ui.json";
import enAgents from "./locales/en/agents.json";
import enMcp from "./locales/en/mcp.json";
import enAccounts from "./locales/en/accounts.json";
import enWebhooks from "./locales/en/webhooks.json";
import enJobs from "./locales/en/jobs.json";
import enAdmin from "./locales/en/admin.json";
import enCards from "./locales/en/cards.json";
import enFolders from "./locales/en/folders.json";
import enPersistent from "./locales/en/persistent.json";
import enSessions from "./locales/en/sessions.json";
import enAutomation from "./locales/en/automation.json";
import jaAuth from "./locales/ja/auth.json";
import jaSettings from "./locales/ja/settings.json";
import jaUi from "./locales/ja/ui.json";
import jaAgents from "./locales/ja/agents.json";
import jaMcp from "./locales/ja/mcp.json";
import jaAccounts from "./locales/ja/accounts.json";
import jaWebhooks from "./locales/ja/webhooks.json";
import jaJobs from "./locales/ja/jobs.json";
import jaAdmin from "./locales/ja/admin.json";
import jaCards from "./locales/ja/cards.json";
import jaFolders from "./locales/ja/folders.json";
import jaPersistent from "./locales/ja/persistent.json";
import jaSessions from "./locales/ja/sessions.json";
import jaAutomation from "./locales/ja/automation.json";
import zhHansAuth from "./locales/zh-Hans/auth.json";
import zhHansSettings from "./locales/zh-Hans/settings.json";
import zhHansUi from "./locales/zh-Hans/ui.json";
import zhHansAgents from "./locales/zh-Hans/agents.json";
import zhHansMcp from "./locales/zh-Hans/mcp.json";
import zhHansAccounts from "./locales/zh-Hans/accounts.json";
import zhHansWebhooks from "./locales/zh-Hans/webhooks.json";
import zhHansJobs from "./locales/zh-Hans/jobs.json";
import zhHansAdmin from "./locales/zh-Hans/admin.json";
import zhHansCards from "./locales/zh-Hans/cards.json";
import zhHansFolders from "./locales/zh-Hans/folders.json";
import zhHansPersistent from "./locales/zh-Hans/persistent.json";
import zhHansSessions from "./locales/zh-Hans/sessions.json";
import zhHansAutomation from "./locales/zh-Hans/automation.json";

export const dictionaries = {
  ko: { shared: koShared, auth: koAuth, settings: koSettings, ui: koUi, agents: koAgents, mcp: koMcp, accounts: koAccounts, webhooks: koWebhooks, jobs: koJobs, admin: koAdmin, cards: koCards, folders: koFolders, persistent: koPersistent, sessions: koSessions, automation: koAutomation },
  en: { shared: enShared, auth: enAuth, settings: enSettings, ui: enUi, agents: enAgents, mcp: enMcp, accounts: enAccounts, webhooks: enWebhooks, jobs: enJobs, admin: enAdmin, cards: enCards, folders: enFolders, persistent: enPersistent, sessions: enSessions, automation: enAutomation },
  ja: { shared: jaShared, auth: jaAuth, settings: jaSettings, ui: jaUi, agents: jaAgents, mcp: jaMcp, accounts: jaAccounts, webhooks: jaWebhooks, jobs: jaJobs, admin: jaAdmin, cards: jaCards, folders: jaFolders, persistent: jaPersistent, sessions: jaSessions, automation: jaAutomation },
  "zh-Hans": { shared: zhHansShared, auth: zhHansAuth, settings: zhHansSettings, ui: zhHansUi, agents: zhHansAgents, mcp: zhHansMcp, accounts: zhHansAccounts, webhooks: zhHansWebhooks, jobs: zhHansJobs, admin: zhHansAdmin, cards: zhHansCards, folders: zhHansFolders, persistent: zhHansPersistent, sessions: zhHansSessions, automation: zhHansAutomation },
};

export * from "./languages";

export function clockOptions() {
  return { ...clock24Options };
}

export function dateTimeWithSecondsOptions(): Intl.DateTimeFormatOptions {
  return { year: "numeric", month: "numeric", day: "numeric", ...clockOptions(), second: "2-digit" };
}

export function createI18n(language: Language): i18n {
  const instance = createInstance();
  void instance.init({
    lng: language,
    fallbackLng: { en: ["ko"], default: ["en"] },
    resources: Object.fromEntries(
      Object.entries(dictionaries).map(([code, translation]) => [code, { translation }]),
    ),
    interpolation: { escapeValue: false },
    initAsync: false,
  });
  return instance;
}
