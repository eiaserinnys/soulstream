import { clock24Options, intlLocale, type Language, type Translate } from "../../../i18n/src/languages";
import type { CardStatus } from "../../../wire-schema/generated/typescript/index";
import { cardBoardStatusLabel } from "../lib/card-board-status-labels";
import { modelPresetReasonLabel, type ModelPresetAvailability } from "../lib/model-preset-availability";

export interface CardExecutionRefusal {
  status: number;
  reason?: string;
  params?: Record<string, unknown>;
  /** 서버 문장. 코드로 바꿀 수 없는 저장된 실패 글만 한국어 화면에 그대로 보인다. */
  detail?: string;
}

export function cardExecutionRefusalMessage(refusal: CardExecutionRefusal, t: Translate, language: Language): string {
  if (refusal.status === 401 || refusal.status === 403) return t("cards.executionAccess");
  if (refusal.status === 409) return t("cards.executionConflict");
  if (refusal.status !== 422) return t("cards.executionConnection");
  return refusedMessage(refusal, t, language);
}

function refusedMessage({ reason, params = {}, detail }: CardExecutionRefusal, t: Translate, language: Language): string {
  const serverText = (key: string) => language === "ko" && detail ? detail : t(key);
  switch (reason) {
    case "settings_missing": return t("cards.executionReason.settingsMissing");
    case "model_preset_unavailable": return modelPresetUnavailable(params, t, language);
    case "model_preset_not_found": return t("cards.executionReason.modelPresetNotFound", { preset: params.preset_id, node: params.node_id });
    case "target_invalid": return serverText("cards.executionReason.targetInvalid");
    case "status_not_runnable": return t("cards.executionReason.statusNotRunnable", { status: statusName(params.status, t, language) });
    case "card_not_found": return t("cards.executionReason.cardNotFound");
    case "request_key_conflict": return t("cards.executionReason.requestKeyConflict");
    case "execution_request_not_found": return t("cards.executionReason.requestNotFound");
    case "start_failed": return t("cards.executionReason.startFailed");
    case "execution_failed": return serverText("cards.executionReason.executionFailed");
    case "start_failed_retry": return serverText("cards.executionReason.startFailedRetry");
    default: return t("cards.executionRefused");
  }
}

function statusName(status: unknown, t: Translate, language: Language): string {
  return language === "ko" ? String(status) : cardBoardStatusLabel(status as CardStatus, t);
}

function modelPresetUnavailable(params: Record<string, unknown>, t: Translate, language: Language): string {
  const preset = params as Partial<Pick<ModelPresetAvailability, "reason_window" | "quota_label" | "resets_at">> & { availability_reason?: string | null };
  const reason = modelPresetReasonLabel({ reason: preset.availability_reason ?? null, reason_window: preset.reason_window,
    quota_label: preset.quota_label, resets_at: null }, t, language) ?? t("shared.modelReason.unavailable");
  const values = { preset: params.preset_id, node: params.node_id, reason };
  const resetsAt = preset.availability_reason === "limit_rejected" ? resetText(preset.resets_at ?? null, language) : null;
  return resetsAt === null
    ? t("cards.executionReason.modelPresetUnavailable", values)
    : t("cards.executionReason.modelPresetLimited", { ...values, resetsAt });
}

function resetText(resetsAt: string | null, language: Language): string | null {
  if (language === "ko") return String(resetsAt);
  const time = resetsAt === null ? Number.NaN : Date.parse(resetsAt);
  if (Number.isNaN(time)) return null;
  return new Intl.DateTimeFormat(intlLocale(language), { month: "numeric", day: "numeric", ...clock24Options }).format(time);
}
