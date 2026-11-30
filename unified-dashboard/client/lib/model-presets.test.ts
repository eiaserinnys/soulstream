import { afterEach, describe, expect, it, vi } from "vitest";

import { createI18n } from "@soulstream/i18n";
import { fetchNodeModelPresets } from "@seosoyoung/soul-ui/shared/model-presets";
import {
  hasNoAvailableModelPreset,
  modelPresetReasonText,
  modelPresetOptionLabel,
  modelPresetSelectionState,
  modelPresetsByAgentBackend,
} from "./model-presets";

const availablePreset = {
  id: "preset-available",
  label: "프리셋 A",
  backend: "backend-a",
  available: true,
  reason: null,
  reason_label: null,
  resets_at: null,
  usage_warning: false,
};

describe("model preset presentation", () => {
  it("keeps an exhausted model selectable and shows its reason and reset time next to the name", () => {
    const exhausted = { ...availablePreset, reason: "quota_exhausted", reason_window: "seven_day" as const,
      reason_label: "7일 사용량 제한", resets_at: "2030-01-02T03:04:00.000Z" };
    expect(modelPresetOptionLabel(exhausted, () => "11/28"))
      .toBe("프리셋 A (7일 사용량 제한, 11/28 해제)");
    expect(modelPresetOptionLabel({ ...exhausted, resets_at: null }))
      .toBe("프리셋 A (7일 사용량 제한)");
    expect(modelPresetSelectionState(exhausted.id, [exhausted], true).valid).toBe(true);
  });

  it("formats the exhausted reset time in the browser's local time by default", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 26, 9, 0));
    const exhausted = { ...availablePreset, reason: "quota_exhausted", reason_window: "seven_day" as const, reason_label: "7일 사용량 제한",
      resets_at: new Date(2026, 10, 28, 3, 20).toISOString() };
    expect(modelPresetOptionLabel(exhausted)).toBe("프리셋 A (7일 사용량 제한, 11. 28. 03:20 해제)");
    expect(modelPresetReasonText(exhausted)).toBe("7일 사용량 제한 · 11. 28. 03:20 해제");
  });

  it("gives a reason column only to blocked or exhausted presets", () => {
    expect(modelPresetReasonText(availablePreset)).toBeNull();
    expect(modelPresetReasonText({ ...availablePreset, usage_warning: true })).toBeNull();
    expect(modelPresetReasonText({ ...availablePreset, reason: "quota_exhausted", reason_label: null })).toBeNull();
  });

  it("detects a ready catalog without any available preset", () => {
    const blocked = { ...availablePreset, available: false, reason: "not_authenticated", reason_label: "미인증" };
    expect(hasNoAvailableModelPreset({ status: "ready", presets: [blocked, blocked] })).toBe(true);
    expect(hasNoAvailableModelPreset({ status: "ready", presets: [] })).toBe(true);
    expect(hasNoAvailableModelPreset({ status: "ready", presets: [blocked, availablePreset] })).toBe(false);
    expect(hasNoAvailableModelPreset({ status: "loading", presets: [] })).toBe(false);
    expect(hasNoAvailableModelPreset({ status: "error", presets: [] })).toBe(false);
  });

  it("puts the agent's backend first and keeps the catalog order otherwise", () => {
    const claude = { ...availablePreset, id: "c1", backend: "claude" };
    const codex1 = { ...availablePreset, id: "x1", backend: "codex" };
    const gemini = { ...availablePreset, id: "g1", backend: "antigravity" };
    const codex2 = { ...availablePreset, id: "x2", backend: "codex" };
    const presets = [claude, codex1, gemini, codex2];
    expect(modelPresetsByAgentBackend(presets, "codex").map(p => p.id)).toEqual(["x1", "x2", "c1", "g1"]);
    expect(modelPresetsByAgentBackend(presets, null)).toBe(presets);
    expect(modelPresetsByAgentBackend(presets, undefined)).toBe(presets);
    expect(modelPresetsByAgentBackend(presets, "none").map(p => p.id)).toEqual(["c1", "x1", "g1", "x2"]);
  });

  it("shows and blocks an actually rejected model while keeping a 0% model selectable", () => {
    const rejected = {
      ...availablePreset,
      id: "preset-rejected",
      available: false,
      reason: "limit_rejected",
      reason_window: "five_hour" as const,
      reason_label: "5시간 한도 거부 중",
      resets_at: "2030-01-02T03:04:00.000Z",
    };
    const exhausted = {
      ...availablePreset,
      id: "preset-exhausted",
      reason: "quota_exhausted",
      reason_window: "seven_day" as const,
      reason_label: "7일 사용량 제한",
      resets_at: "2030-01-02T03:04:00.000Z",
    };

    expect(modelPresetOptionLabel(rejected, () => "12:20"))
      .toBe("프리셋 A (5시간 한도 거부 중) · 12:20 해제");
    expect(modelPresetSelectionState(rejected.id, [rejected], true).valid).toBe(false);
    expect(modelPresetOptionLabel(exhausted, () => "12:20")).toBe("프리셋 A (7일 사용량 제한, 12:20 해제)");
    expect(modelPresetSelectionState(exhausted.id, [exhausted], true).valid).toBe(true);
  });

  it("formats the unavailable reason for a picker row without repeating the model name", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 12, 8, 0));
    const rejected = {
      ...availablePreset,
      available: false,
      reason: "limit_rejected",
      reason_window: "seven_day" as const,
      reason_label: "7일 한도 거부 중",
      resets_at: new Date(2026, 9, 15, 13, 19).toISOString(),
    };

    expect(modelPresetReasonText(rejected)).toBe("7일 한도 거부 중 · 10. 15. 13:19 해제");
    expect(modelPresetReasonText({ ...rejected, resets_at: null }))
      .toBe("7일 한도 거부 중");
    expect(modelPresetReasonText(availablePreset)).toBeNull();
    expect(modelPresetReasonText({ ...rejected, reason_label: null })).toBeNull();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("formats reset dates in local time only when the reset day differs from today", () => {
    const now = new Date(2026, 9, 12, 8, 0);
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const resetLabel = (date: Date) => modelPresetOptionLabel({
      ...availablePreset,
      available: false,
      reason: "limit_rejected",
      reason_window: "seven_day",
      reason_label: "7일 한도 거부 중",
      resets_at: date.toISOString(),
    });

    expect(resetLabel(new Date(2026, 9, 12, 13, 19)))
      .toBe("프리셋 A (7일 한도 거부 중) · 13:19 해제");
    expect(resetLabel(new Date(2026, 9, 13, 1, 30)))
      .toBe("프리셋 A (7일 한도 거부 중) · 10. 13. 01:30 해제");
    expect(resetLabel(new Date(2026, 9, 15, 13, 19)))
      .toBe("프리셋 A (7일 한도 거부 중) · 10. 15. 13:19 해제");
  });

  it("renders the reason from server codes plus a locally formatted reset time", () => {
    expect(modelPresetOptionLabel({
      ...availablePreset,
      id: "preset-limited",
      label: "프리셋 B",
      available: false,
      reason: "quota_exhausted",
      reason_window: "seven_day",
      quota_label: "Fable",
      reason_label: "7일 (Fable) 사용량 제한",
      resets_at: "2026-07-28T03:20:00.000Z",
    }, () => "12:20")).toBe("프리셋 B (7일 (Fable) 사용량 제한) · 12:20 해제");
  });

  it("shows English reasons from the server codes", () => {
    const en = createI18n("en").t;
    const rejected = { ...availablePreset, label: "Preset A", available: false, reason: "limit_rejected",
      reason_window: "five_hour" as const, reason_label: "5시간 한도 거부 중", resets_at: "2030-01-02T03:04:00.000Z" };
    const label = modelPresetOptionLabel(rejected, () => "12:20", true, en, "en");
    const reason = modelPresetReasonText({ ...rejected, resets_at: null }, en, "en");
    expect(label).toMatch(/^Preset A \(.*5-hour.*\) · .*12:20/);
    expect(label).not.toMatch(/[가-힣]/);
    expect(reason).toMatch(/5-hour/);
    expect(modelPresetOptionLabel({ ...rejected, reason: "env_unresolved", reason_window: null, reason_label: "키 미설정", resets_at: null },
      undefined, true, en, "en")).not.toMatch(/[가-힣]/);
  });

  it("keeps a usage-warning preset selectable", () => {
    const warningPreset = {
      ...availablePreset,
      id: "preset-warning",
      usage_warning: true,
    };
    expect(modelPresetOptionLabel(warningPreset))
      .toBe("프리셋 A (사용량 확인 지연)");
    expect(modelPresetSelectionState("preset-warning", [warningPreset], true)).toEqual({
      preset: expect.objectContaining({ id: "preset-warning", usage_warning: true }),
      valid: true,
      warning: null,
    });
  });

  it("does not replace missing or unavailable inherited values", () => {
    expect(modelPresetSelectionState("preset-missing", [availablePreset], true)).toEqual({
      preset: null,
      valid: false,
      warning: "선택한 모델을 이 노드에서 사용할 수 없습니다. 모델을 다시 선택해 주세요.",
    });
    expect(modelPresetSelectionState("preset-limited", [{
      ...availablePreset,
      id: "preset-limited",
      available: false,
    }], true)).toEqual({
      preset: expect.objectContaining({ id: "preset-limited" }),
      valid: false,
      warning: "선택한 모델을 이 노드에서 사용할 수 없습니다. 모델을 다시 선택해 주세요.",
    });
  });

  it("does not block submission before availability is resolved", () => {
    expect(modelPresetSelectionState("preset-inherited", [], false)).toEqual({
      preset: null,
      valid: true,
      warning: null,
    });
  });

  it("loads the wrapped node preset response", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ model_presets: [availablePreset] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(fetchNodeModelPresets("node/a", createI18n("ko").t, fetchImplementation))
      .resolves.toEqual([availablePreset]);
    expect(fetchImplementation).toHaveBeenCalledWith("/api/nodes/node%2Fa/model-presets", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  });
});

it("uses existing warning and exhausted labels for Antigravity without showing headroom numbers", () => {
  const antigravity = { ...availablePreset, id: "gemini-3.8-flash", label: "Gemini - 3.8 Flash", backend: "antigravity",
    weekly_headroom: { status: "ok" as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: null, observed_at: null, quota_label: "7일" } };
  const delayed = { ...antigravity, usage_warning: true };
  expect(modelPresetOptionLabel(delayed)).toBe("Gemini - 3.8 Flash (사용량 확인 지연)");
  expect(modelPresetSelectionState(delayed.id, [delayed], true).valid).toBe(true);
  const exhausted = { ...antigravity, reason: "quota_exhausted", reason_window: "seven_day" as const, reason_label: "7일 사용량 제한" };
  expect(modelPresetOptionLabel(exhausted)).toBe("Gemini - 3.8 Flash (7일 사용량 제한)");
  expect(modelPresetSelectionState(exhausted.id, [exhausted], true).valid).toBe(true);
  const unconfigured = { ...antigravity, available: false, reason: "not_authenticated", reason_label: "미인증" };
  expect(modelPresetOptionLabel(unconfigured)).toBe("Gemini - 3.8 Flash (미인증)");
  expect(modelPresetSelectionState(unconfigured.id, [unconfigured], true).valid).toBe(false);
});
