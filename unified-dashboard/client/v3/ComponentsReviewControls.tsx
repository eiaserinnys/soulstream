import { useState } from "react";
import type { AgentInfo } from "@seosoyoung/soul-ui";
import { AgentSelectionField } from "./AgentSelectionField";
import { NodeModelPresetSelect } from "../components/NodeModelPresetSelect";
import { RecurringScheduleEditor } from "../components/RecurringScheduleEditor";
import { SettingFieldWidget, type SettingField } from "../components/config/SettingFieldWidget";
import { defaultRecurringSchedule, type RecurringScheduleDraft } from "../lib/recurring-schedule";
import type { NodeModelPresetCatalog } from "../lib/use-node-model-preset-catalog";
import "./v3-context-succession.css";
import { AgentSettingsReviewSample } from "./ComponentsReviewAgentSettings";

const agents: AgentInfo[] = [{ id: "agent-q", name: "라온빈" }, { id: "agent-s", name: "새마음" }];
const rejectedTodayResetAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const catalog: NodeModelPresetCatalog = {
  nodeId: "components-local", status: "ready", presets: [
    { id: "gemini-3.8-uniform", label: "Gemini - 3.8 Flash", backend: "antigravity", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: { status: "ok" as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: "2026-10-20T16:54:02Z", observed_at: "2026-10-14T00:00:00Z", quota_label: "7일" } },
    { id: "gemini-4-argon", label: "Gemini - 4 Argon", backend: "antigravity", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: { status: "ok" as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: "2026-10-20T16:54:02Z", observed_at: "2026-10-14T00:00:00Z", quota_label: "7일" } },
    { id: "sol", label: "Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false },
    { id: "exhausted-sol", label: "Quebec (사용량 소진 예시)", backend: "codex", available: true, reason: "quota_exhausted", reason_label: "7일 사용량 제한", resets_at: null, usage_warning: false },
    { id: "rejected-opus", label: "Claude - Opus", backend: "claude", available: false, reason: "limit_rejected", reason_label: "5시간 한도 거부 중", resets_at: rejectedTodayResetAt, usage_warning: false },
    { id: "rejected-model-a", label: "Claude - Model A", backend: "claude", available: false, reason: "limit_rejected", reason_label: "7일 한도 거부 중", resets_at: "2030-01-02T03:04:00.000Z", usage_warning: false },
    { id: "unavailable-astra", label: "Codex - 6 Kilo", backend: "codex", available: false, reason: "disabled", reason_label: "사용 불가", resets_at: null, usage_warning: false },
  ],
};
const fields: SettingField[] = [
  { key: "sample-text", field_name: "sample-text", label: "입력", description: "설정 화면에서 사용하는 문자열 입력입니다.", value: "샘플 값", value_type: "str", sensitive: false, hot_reloadable: true, read_only: false },
  { key: "sample-toggle", field_name: "sample-toggle", label: "토글", description: "켜짐과 꺼짐을 확인합니다.", value: true, value_type: "bool", sensitive: false, hot_reloadable: true, read_only: false },
  { key: "sample-sensitive", field_name: "sample-sensitive", label: "마스킹", description: "샘플 값의 숨김과 표시를 확인합니다.", value: "샘플 비밀값", value_type: "str", sensitive: true, hot_reloadable: false, read_only: false },
  { key: "sample-readonly", field_name: "sample-readonly", label: "읽기 전용", description: "비활성 입력 상태입니다.", value: "변경 불가", value_type: "str", sensitive: false, hot_reloadable: false, read_only: true },
];

/** Real fields with local catalogs and callbacks; no settings or session mutations. */
export function ComponentsReviewControls() {
  const [agent, setAgent] = useState("agent-q");
  const [model, setModel] = useState("sol");
  const [schedule, setSchedule] = useState<RecurringScheduleDraft>(() => ({ ...defaultRecurringSchedule(), mode: "monthly", monthDays: [1, 15, 28] }));
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map(field => [field.key, String(field.value)])));
  return <div className="v3-components-samples" data-testid="components-review-controls">
    <div className="v3-components-sample">
      <p className="v3-components-label">AgentSelectionField · 지정 / 미지정 / 비활성</p>
      <div className="v3-succession-assignment">
        <AgentSelectionField agents={agents} value={agent} presentation="session" disabled={false} onChange={setAgent}/>
        <AgentSelectionField agents={agents} value="" presentation="execution-defaults" disabled onChange={() => undefined}/>
        <NodeModelPresetSelect nodeId={catalog.nodeId} value={model} label="실행 모델" className="v3-model-preset-field"
          triggerClassName="v3-model-preset-trigger" modelPresetCatalog={catalog} onValueChange={setModel}/>
      </div>
    </div>
    <div className="v3-components-sample">
      <p className="v3-components-label">SettingFieldWidget · 입력 / 토글 / 마스킹 / 읽기 전용</p>
      {fields.map(field => <SettingFieldWidget key={field.key} field={field} value={values[field.key]}
        onChange={value => setValues(current => ({ ...current, [field.key]: value }))}/>)}
    </div>
    <div className="v3-components-sample" data-testid="recurring-schedule-review-sample">
      <p className="v3-components-label">RecurringScheduleEditor · 매월 날짜</p>
      <RecurringScheduleEditor value={schedule} onChange={setSchedule} scheduleKind="recurring" />
    </div>
    <AgentSettingsReviewSample/>
  </div>;
}
