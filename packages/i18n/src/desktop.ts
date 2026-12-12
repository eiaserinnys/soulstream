import koDesktop from "./locales/ko/desktop.json";
import { common as koUiCommon } from "./locales/ko/ui.json";
import { title as koSettingsTitle, loading as koSettingsLoading } from "./locales/ko/settings.json";
import { common as koJobsCommon } from "./locales/ko/jobs.json";
import { sections as koFolderSections } from "./locales/ko/folders.json";
import { common as koAccountsCommon } from "./locales/ko/accounts.json";
import { later as koMcpLater } from "./locales/ko/mcp.json";
import enDesktop from "./locales/en/desktop.json";
import { common as enUiCommon } from "./locales/en/ui.json";
import { title as enSettingsTitle, loading as enSettingsLoading } from "./locales/en/settings.json";
import { common as enJobsCommon } from "./locales/en/jobs.json";
import { sections as enFolderSections } from "./locales/en/folders.json";
import { common as enAccountsCommon } from "./locales/en/accounts.json";
import { later as enMcpLater } from "./locales/en/mcp.json";
import jaDesktop from "./locales/ja/desktop.json";
import { common as jaUiCommon } from "./locales/ja/ui.json";
import { title as jaSettingsTitle, loading as jaSettingsLoading } from "./locales/ja/settings.json";
import { common as jaJobsCommon } from "./locales/ja/jobs.json";
import { sections as jaFolderSections } from "./locales/ja/folders.json";
import { common as jaAccountsCommon } from "./locales/ja/accounts.json";
import { later as jaMcpLater } from "./locales/ja/mcp.json";
import zhHansDesktop from "./locales/zh-Hans/desktop.json";
import { common as zhHansUiCommon } from "./locales/zh-Hans/ui.json";
import { title as zhHansSettingsTitle, loading as zhHansSettingsLoading } from "./locales/zh-Hans/settings.json";
import { common as zhHansJobsCommon } from "./locales/zh-Hans/jobs.json";
import { sections as zhHansFolderSections } from "./locales/zh-Hans/folders.json";
import { common as zhHansAccountsCommon } from "./locales/zh-Hans/accounts.json";
import { later as zhHansMcpLater } from "./locales/zh-Hans/mcp.json";

export * from "./languages";

/** The soul-desktop screens: its own namespace and the web keys it reuses. */
export const desktopDictionaries = {
  ko: {
    desktop: koDesktop,
    ui: { common: koUiCommon },
    settings: { title: koSettingsTitle, loading: koSettingsLoading },
    jobs: { common: koJobsCommon },
    folders: { sections: koFolderSections },
    accounts: { common: koAccountsCommon },
    mcp: { later: koMcpLater },
  },
  en: {
    desktop: enDesktop,
    ui: { common: enUiCommon },
    settings: { title: enSettingsTitle, loading: enSettingsLoading },
    jobs: { common: enJobsCommon },
    folders: { sections: enFolderSections },
    accounts: { common: enAccountsCommon },
    mcp: { later: enMcpLater },
  },
  ja: {
    desktop: jaDesktop,
    ui: { common: jaUiCommon },
    settings: { title: jaSettingsTitle, loading: jaSettingsLoading },
    jobs: { common: jaJobsCommon },
    folders: { sections: jaFolderSections },
    accounts: { common: jaAccountsCommon },
    mcp: { later: jaMcpLater },
  },
  "zh-Hans": {
    desktop: zhHansDesktop,
    ui: { common: zhHansUiCommon },
    settings: { title: zhHansSettingsTitle, loading: zhHansSettingsLoading },
    jobs: { common: zhHansJobsCommon },
    folders: { sections: zhHansFolderSections },
    accounts: { common: zhHansAccountsCommon },
    mcp: { later: zhHansMcpLater },
  },
};
