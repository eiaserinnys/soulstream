import { chromeI18n } from "./chrome-i18n.js";

// The Korean assertions in the suite run against the Korean messages.
Object.assign(globalThis, { chrome: { i18n: chromeI18n("ko") } });
