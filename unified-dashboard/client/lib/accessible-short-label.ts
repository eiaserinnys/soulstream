import type { useTranslation } from "react-i18next";

type Translate = ReturnType<typeof useTranslation>["t"];

export function accessibleShortLabel(t: Translate, short: string, full: string): string | undefined {
  if (short === full) return undefined;
  return full.includes(short) ? full : t("ui.shortLabelWithFull", { short, full });
}
