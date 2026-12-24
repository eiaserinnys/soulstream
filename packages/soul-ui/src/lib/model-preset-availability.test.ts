import { expect, it } from "vitest";
import { createI18n } from "@soulstream/i18n";

import { modelPresetReasonLabel, providerQuotaName, type ModelPresetAvailability } from "./model-preset-availability";

const en = createI18n("en").t;
const ko = createI18n("ko").t;
type Reason = Pick<ModelPresetAvailability, "reason" | "reason_window" | "quota_label" | "resets_at">
  & Partial<Pick<ModelPresetAvailability, "reason_label">>;
const preset = (value: Partial<Reason>): Reason => ({ reason: null, resets_at: null, ...value });

const SERVER_CASES: [Partial<Reason>, string][] = [
  [{ reason: "env_unresolved" }, "키 미설정"],
  [{ reason: "not_authenticated" }, "미인증"],
  [{ reason: "limit_rejected", reason_window: "five_hour", quota_label: null }, "5시간 한도 거부 중"],
  [{ reason: "limit_rejected", reason_window: "seven_day", quota_label: null }, "7일 한도 거부 중"],
  [{ reason: "limit_rejected", reason_window: null, quota_label: null }, "한도 거부 중"],
  [{ reason: "quota_exhausted", reason_window: "five_hour", quota_label: "5시간" }, "5시간 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: "seven_day", quota_label: "Mike" }, "7일 (Mike) 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: "seven_day", quota_label: "7일 (Mike)" }, "7일 (Mike) 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: null, quota_label: "월간 추가 사용량" }, "월간 추가 사용량 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: null, quota_label: "Mike" }, "Mike 사용량 제한"],
];

it.each(SERVER_CASES)("한국어 글은 서버 사유 이름표와 같다 (%j)", (value, label) => {
  expect(modelPresetReasonLabel(preset(value), ko, "ko")).toBe(label);
});

it.each([
  ...SERVER_CASES.map(([value]) => value),
  { reason: "limit_rejected" },
  { reason: "quota_exhausted" },
  { reason: "disabled" },
])("영어 글은 사유와 창 조합마다 영어다 (%j)", (value) => {
  const label = modelPresetReasonLabel(preset(value), en, "en");

  expect(label).toBeTruthy();
  expect(label).not.toMatch(/[가-힣]/);
  expect(label).not.toMatch(/modelReason|\b(shared|accounts)\.[a-z]/);
});

it("창이 있는 영어 사유는 창과 한도 이름을 담는다", () => {
  expect(modelPresetReasonLabel(preset({ reason: "limit_rejected", reason_window: "five_hour" }), en, "en")).toMatch(/5-hour/);
  expect(modelPresetReasonLabel(preset({ reason: "quota_exhausted", reason_window: "seven_day", quota_label: "Mike" }), en, "en"))
    .toMatch(/7-day.*Mike/);
});

it("새 필드가 없는 옛 응답은 창 없는 일반 사유다", () => {
  expect(modelPresetReasonLabel({ reason: "limit_rejected", resets_at: null }, ko, "ko")).toBe("한도 거부 중");
  expect(modelPresetReasonLabel({ reason: "quota_exhausted", resets_at: null }, ko, "ko")).toBe("사용량 제한");
});

it("사유가 없으면 null이고 모르는 사유는 일반 글이다", () => {
  expect(modelPresetReasonLabel(preset({}), en, "en")).toBeNull();
  expect(modelPresetReasonLabel(preset({ reason: "disabled" }), ko, "ko")).toBe("사용할 수 없음");
});

it("해제 시각 서식을 주면 사유 뒤에 붙인다", () => {
  const value = preset({ reason: "limit_rejected", reason_window: "five_hour", resets_at: "2030-01-02T03:04:00.000Z" });
  expect(modelPresetReasonLabel(value, ko, "ko", () => "12:20")).toBe("5시간 한도 거부 중 · 12:20 해제");
  expect(modelPresetReasonLabel(value, ko, "ko")).toBe("5시간 한도 거부 중");
});

const SERVER_LABELS: [Partial<Reason>, string][] = [
  [{ reason: "quota_exhausted" }, "7일 (Mike) 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: "seven_day", quota_label: "Mike" }, "7일 (Mike) 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: "seven_day", quota_label: "리뷰" }, "7일 (리뷰) 사용량 제한"],
  [{ reason: "quota_exhausted", reason_window: "seven_day", quota_label: null }, "7일 (7d) 사용량 제한"],
  [{ reason: "limit_rejected" }, "5시간 한도 거부 중"],
];

it.each(SERVER_LABELS)("한국어 화면은 옛 응답과 새 응답 모두 서버 사유 글을 그대로 보인다 (%j)", (value, reasonLabel) => {
  expect(modelPresetReasonLabel(preset({ ...value, reason_label: reasonLabel }), ko, "ko")).toBe(reasonLabel);
});

it("서버 사유 글 뒤에도 해제 시각이 붙고 영어 화면은 코드로 만든다", () => {
  const value = preset({ reason: "quota_exhausted", reason_window: "seven_day", quota_label: "리뷰",
    reason_label: "7일 (리뷰) 사용량 제한", resets_at: "2030-01-02T03:04:00.000Z" });

  expect(modelPresetReasonLabel(value, ko, "ko", () => "12:20")).toBe("7일 (리뷰) 사용량 제한 · 12:20 해제");
  expect(modelPresetReasonLabel(value, en, "en")).toBe(en("shared.modelReason.quotaExhaustedSevenDay"));
});

it("서버의 한국어 기본값은 한도 이름이 아니고 공급자 이름은 이름이다", () => {
  expect(providerQuotaName("7일")).toBeNull();
  expect(providerQuotaName("Mike")).toBe("Mike");
  expect(providerQuotaName(null)).toBeNull();
});

it.each([
  ["en", "No permission to use an account"],
  ["ja", "アカウントの使用権限がありません"],
  ["ko", "계정 사용 권한 없음"],
  ["zh-Hans", "没有可用账号的使用权限"],
] as const)("labels missing account permission in %s", (language, label) => {
  const reason = preset({ reason: "no_account_permission", reason_label: "계정 사용 권한 없음" });
  expect(modelPresetReasonLabel(reason, createI18n(language).t, language)).toBe(label);
});
