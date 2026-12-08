import { useState } from "react";
import { Button } from "@seosoyoung/soul-ui";

import { ModelPresetPicker } from "../components/agent-settings/ModelPresetPicker";
import { SettingsLeaveConfirm, SettingsSaveBar } from "../components/agent-settings/SettingsSaveBar";
import { AgentTabs } from "../components/agent-settings/AgentTabs";
import type { AgentTab } from "../components/agent-settings/agent-profile-model";
import { unionPresets, type ModelPresetUnion } from "../components/agent-settings/model-preset-union";

const preset = (id: string, backend: string, extra: Record<string, unknown> = {}) =>
  ({ id, label: id, backend, available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, ...extra });
const exhausted = preset("sample-flash", "claude", { available: false, reason: "quota_exhausted", reason_label: "월 한도 소진", resets_at: "2030-12-10T00:00:00.000Z" });
const union: ModelPresetUnion = {
  loading: false,
  nodeIds: ["node-a", "node-b"],
  failedNodeIds: [],
  retry: () => undefined,
  groups: unionPresets([
    ["node-a", [preset("sample-a", "claude"), preset("sample-sol", "codex"), exhausted]],
    ["node-b", [preset("sample-a", "claude", { available: false, reason: "not_authenticated", reason_label: "로그인 필요" }), exhausted]],
  ]),
};

export function AgentSettingsReviewSample() {
  const [model, setModel] = useState("sample-sol");
  const [tab, setTab] = useState<AgentTab>("execution");
  const [leaving, setLeaving] = useState(false);
  return <>
    <div className="v3-components-sample" data-component="ModelPresetPicker">
      <p className="v3-components-label">ModelPresetPicker · 두 노드 합집합 · 백엔드 묶음 · 한도 소진 · 찾기</p>
      <ModelPresetPicker label="모델" value={model} emptyLabel="미지정" union={union} onChange={setModel}/>
    </div>
    <div className="v3-components-sample" data-component="AgentTabs">
      <p className="v3-components-label">AgentTabs · 여섯 탭 · 바뀐 탭의 점 · 좁은 폭 옆으로 넘김</p>
      <AgentTabs value={tab} changes={{ execution: 2, tools: 1 }} enabled={() => true} onChange={setTab}/>
    </div>
    <div className="v3-components-sample" data-component="SettingsSaveBar">
      <p className="v3-components-label">SettingsSaveBar · 바뀜 · 저장 중 · 실패 · 이동 확인</p>
      <SettingsSaveBar summary="실행 2곳, 도구와 권한 1곳" busy={false} notice={null} onDiscard={() => undefined} onSave={() => undefined}/>
      <SettingsSaveBar summary="개요 1곳" busy notice={{ tone: "error", text: "프로필 저장에 실패했습니다." }} onDiscard={() => undefined} onSave={() => undefined}/>
      {leaving
        ? <SettingsLeaveConfirm count={3} destination="라온빈" busy={false} onStay={() => setLeaving(false)} onDiscard={() => setLeaving(false)} onSave={() => setLeaving(false)}/>
        : <Button type="button" variant="outline" size="sm" onClick={() => setLeaving(true)}>이동 확인 줄 보기</Button>}
    </div>
  </>;
}
