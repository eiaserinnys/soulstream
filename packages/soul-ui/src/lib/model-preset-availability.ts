import type { Language, Translate } from "../../../i18n/src/languages";

import type { UsageSummaryProviderName } from "./usage-summary";

interface WeeklyHeadroom {
  status: "ok" | "stale" | "unavailable";
  headroom: number | null;
  remaining_percent: number | null;
  window_remaining_percent: number | null;
  resets_at: string | null;
  observed_at: string | null;
  quota_label: string | null;
  blocking_quota?: { label: string; resets_at: string | null } | null;
}

export interface ModelPresetAvailability {
  id: string;
  label: string;
  backend: string;
  usage_provider?: UsageSummaryProviderName | null;
  available: boolean;
  reason: string | null;
  reason_label: string | null;
  reason_window?: "five_hour" | "seven_day" | null;
  quota_label?: string | null;
  resets_at: string | null;
  usage_warning: boolean;
  supported_efforts?: readonly string[];
  default_effort?: string;
  weekly_headroom?: WeeklyHeadroom | null;
}

type ModelPresetReason = Pick<ModelPresetAvailability, "reason" | "reason_window" | "quota_label" | "resets_at">
  & Partial<Pick<ModelPresetAvailability, "reason_label">>;

/** 서버의 사유 코드를 화면 언어의 사유 글로 바꾼다. 한국어 화면은 서버 사유 글이 있으면 그대로 쓴다. 사유가 없으면 null이다. */
export function modelPresetReasonLabel(
  preset: ModelPresetReason,
  t: Translate,
  language: Language,
  formatResetTime?: (value: string) => string | null,
): string | null {
  if (!preset.reason) return null;
  const label = language === "ko" && preset.reason_label ? preset.reason_label : reasonText(preset, t, language);
  const reset = preset.resets_at && formatResetTime ? formatResetTime(preset.resets_at) : null;
  return reset ? `${label} · ${t("accounts.quota.resets", { value: reset })}` : label;
}

/** quota_label에는 공급자 이름과 서버의 한국어 기본값(「7일」)이 함께 오고 기계 필드가 없어 한글이 있으면 이름으로 보지 않는다. */
export function providerQuotaName(quotaLabel: string | null | undefined): string | null {
  const label = quotaLabel?.trim() ?? "";
  return label && !/[가-힣]/.test(label) ? label : null;
}

function reasonText(preset: ModelPresetReason, t: Translate, language: Language): string {
  switch (preset.reason) {
    case "env_unresolved": return t("shared.modelReason.envUnresolved");
    case "no_account_permission": return t("shared.modelReason.noAccountPermission");
    case "not_authenticated": return t("accounts.providers.unauthenticated");
    case "limit_rejected":
      if (preset.reason_window === "five_hour") return t("shared.modelReason.limitRejectedFiveHour");
      if (preset.reason_window === "seven_day") return t("shared.modelReason.limitRejectedSevenDay");
      return t("shared.modelReason.limitRejected");
    case "quota_exhausted": return quotaText(preset, t, language);
    default: return t("shared.modelReason.unavailable");
  }
}

function quotaText(preset: ModelPresetReason, t: Translate, language: Language): string {
  const label = preset.quota_label?.trim();
  const name = providerQuotaName(label);
  if (label && !name && language === "ko") return t("shared.modelReason.quotaExhaustedNamed", { name: label });
  if (preset.reason_window === "five_hour")
    return name ? t("shared.modelReason.quotaExhaustedFiveHourNamed", { name }) : t("shared.modelReason.quotaExhaustedFiveHour");
  if (preset.reason_window === "seven_day")
    return name ? t("shared.modelReason.quotaExhaustedSevenDayNamed", { name }) : t("shared.modelReason.quotaExhaustedSevenDay");
  return name ? t("shared.modelReason.quotaExhaustedNamed", { name }) : t("shared.modelReason.quotaExhausted");
}
