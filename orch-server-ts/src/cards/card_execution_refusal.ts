import { ModelPresetAvailabilityError } from "../model/model_preset_availability.js";

/** 응답 본문 reason으로 나가는 카드 실행 거부 사유. 화면은 문장을 읽지 않고 이 코드로 글을 고른다. */
export type CardExecutionRefusalReason =
  | "settings_missing" | "model_preset_unavailable" | "model_preset_not_found" | "target_invalid"
  | "status_not_runnable" | "card_not_found" | "request_key_conflict" | "execution_request_not_found"
  | "start_failed" | "execution_failed" | "start_failed_retry";
export type CardErrorParams = Readonly<Record<string, string | number | null>>;
export type CardSettingsRefusal = { reason: CardExecutionRefusalReason; params?: CardErrorParams };

export function cardExecutionSettingsRequired(message: string, refusal: CardSettingsRefusal) {
  return Object.assign(new Error(message), { statusCode: 422, code: "CARD_EXECUTION_SETTINGS_REQUIRED", ...refusal });
}

export function cardSettingsRefusal(error: unknown, target: { nodeId: string; modelPreset: string | null }): CardSettingsRefusal {
  const cause = (error ?? {}) as Partial<Pick<ModelPresetAvailabilityError, "code" | "presetId" | "nodeId" | "availability">>;
  const preset = { preset_id: cause.presetId ?? target.modelPreset, node_id: cause.nodeId ?? target.nodeId };
  if (cause.code === "MODEL_PRESET_NOT_FOUND") return { reason: "model_preset_not_found", params: preset };
  if (cause.code !== "MODEL_PRESET_UNAVAILABLE") return { reason: "target_invalid" };
  const availability = cause.availability;
  return { reason: "model_preset_unavailable", params: { ...preset,
    availability_reason: availability?.reason ?? null,
    reason_window: availability?.reason_window ?? null,
    quota_label: availability?.quota_label ?? null,
    resets_at: availability?.resets_at ?? null } };
}
