import { createI18n, type Translate } from "@soulstream/i18n";
import { getI18n } from "react-i18next";

import { toastManager } from "../components/ui/toast";

export function toastActionFailure(message: (t: Translate) => string): void {
  const i18n = getI18n();
  const t: Translate = i18n ? (key, values) => String(i18n.t(key, values as never)) : createI18n("en").t;
  toastManager.add({ title: message(t), type: "error" });
}

export function failureDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
