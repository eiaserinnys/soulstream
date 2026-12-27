import { SettingsDetailHeader } from "../components/config/SettingsListDetail";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import type { ModelPresetAvailability } from "@seosoyoung/soul-ui/lib/model-preset-availability";

import { PersistentSessionDetails, persistentSessionDetailsDraft } from "../components/PersistentSessionDetails";
import { PersistentSessionMonitoring } from "../components/PersistentSessionMonitoring";
import type { PersistentSession } from "../lib/persistent-sessions";

const resource: PersistentSession = {
  pas_kind: "team",
  session_id: "components-pas-review",
  display_name: "검수 관제",
  node_id: "sample-node",
  folder_id: "sample-folder",
  agent_id: "agent-q",
  agent_name: "라온빈",
  persistent: true,
  settings: {
    default_model: { model_preset: "claude-sigma", reasoning_effort: "xhigh" },
    fallback_models: [
      { model_preset: "gemini-4-argon", reasoning_effort: "high" },
      { model_preset: "codex-6.1-quebec", reasoning_effort: "high" },
    ],
    show_generation_separator: true,
    show_character: true,
    animate_character: true,
    show_jev_candidates: true,
    notify_node_connected: true,
    turn_usage_mode: "collapsed",
    show_turn_usage: true,
  },
  runtime: {
    current_model: { model_preset: "claude-sigma", reasoning_effort: "xhigh", model: "claude-opus-model" },
    pending: { target_model_preset: "sample-opus", target_reasoning_effort: null },
  },
};

/** The same session moved to another node while its default model still runs on the first: the run node becomes a choice. */
const remoteResource: PersistentSession = {
  ...resource,
  session_id: "components-pas-review-remote",
  node_id: "sample-node-b",
  settings: { ...resource.settings, default_model: { ...resource.settings.default_model, node_id: "sample-node" } },
};

const noEffortResource: PersistentSession = {
  ...resource,
  session_id: "components-pas-review-no-effort",
  settings: { ...resource.settings, default_model: { model_preset: "sample-no-effort", reasoning_effort: null } },
  runtime: { current_model: { model_preset: "sample-no-effort", reasoning_effort: null, model: "sample-model" }, pending: null },
};

const modelPresetCatalog = {
  status: "ready" as const,
  nodeId: "sample-node",
  presets: [
    { id: "claude-sigma", label: "Claude Opus 5.5", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      supported_efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "xhigh" },
    { id: "codex-6.1-quebec", label: "Codex 6.1 Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      supported_efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], default_effort: "high" },
    { id: "sample-no-effort", label: "추론 강도 없는 모델", backend: "sample", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false },
  ],
};

const modelAvailability: ModelPresetAvailability[] = [
  { id: "claude-sigma", label: "Claude Opus 5.5", backend: "claude", available: true, reason: null, reason_label: null, resets_at: "2026-10-08T00:00:00.000Z", usage_warning: false,
    weekly_headroom: { status: "ok", headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: "2026-10-08T00:00:00.000Z", observed_at: "2026-10-06T02:00:00.000Z", quota_label: "7일" } },
  { id: "gemini-4-argon", label: "Gemini 4 Argon", backend: "antigravity", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: "ok", headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: null, observed_at: "2026-10-06T02:01:00.000Z", quota_label: "7일" } },
  { id: "codex-6.1-quebec", label: "Codex 6.1 Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: "ok", headroom: -56.6, remaining_percent: 21, window_remaining_percent: 77.6, resets_at: null, observed_at: "2026-10-06T02:01:00.000Z", quota_label: "7일" } },
];

/** Both sample nodes carry the sample session's profile. */
const listSampleAgents = async () => [{ id: resource.agent_id ?? "", name: resource.agent_name ?? "" }];

export function PersistentSessionSettingsReviewSample() {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => persistentSessionDetailsDraft(resource));
  const [remoteDraft, setRemoteDraft] = useState(() => persistentSessionDetailsDraft(remoteResource));
  const [noEffortDraft, setNoEffortDraft] = useState(() => persistentSessionDetailsDraft(noEffortResource));
  const monitorRequest = (result: "values" | "empty" | "loading" | "error" | "decision" | "no-decision"): typeof fetch => async (input) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (url.pathname.endsWith("/model-presets")) return Response.json({ model_presets: result === "values" ? modelAvailability : [] });
    if (result === "loading") return await new Promise<Response>(() => undefined);
    if (result === "error") return new Response("unavailable", { status: 503 });
    const messages = result === "values" ? [
      { id: 106, event_type: "complete", payload: { usage: { input_tokens: 14320, output_tokens: 2840 }, turn_cost_usd: 0.62 }, created_at: "2026-10-06T03:40:12.418Z" },
      { id: 105, event_type: "user_message", payload: { text: "요약해 주세요." }, created_at: "2026-10-06T03:39:00.000Z" },
      { id: 104, event_type: "context_usage", payload: { used_tokens: 326000, max_tokens: 1000000, percent: 32.6, estimated: false }, created_at: "2026-10-06T03:38:00.000Z" },
      { id: 103, event_type: "generation_started", payload: { generation: 7, reason: "weekly_headroom", current: { model: "gpt-6.1-sol-preview-2026-09-30-long" } }, created_at: "2026-10-06T03:18:12.418Z" },
      { id: 102, event_type: "complete", payload: { usage: { input_tokens: 8900, output_tokens: 1200 }, turn_cost_usd: 0.31 }, created_at: "2026-10-06T02:30:00.000Z" },
      { id: 101, event_type: "context_usage", payload: { used_tokens: 124000, max_tokens: 1000000, percent: 12.4, estimated: false }, created_at: "2026-10-06T02:29:00.000Z" },
      { id: 100, event_type: "generation_started", payload: { generation: 6, reason: "weekly_headroom", current: { model: "gpt-6.1-sol-preview-2026-09-30-long" } }, created_at: "2026-10-06T02:00:00.000Z" },
    ] : result === "decision" ? [
      { id: 112, event_type: "debug", payload: { kind: "persistent_decision", trigger: "turn_end", action: "wait_until", target_preset: "sample-opus", rule: "weekly_headroom", reason: "다음 확인 시각까지 기다립니다.", inputs_snapshot: {} }, created_at: "2026-10-06T03:40:12.418Z" },
      { id: 111, event_type: "debug", payload: { kind: "persistent_decision", trigger: "turn_end", action: "new_generation", target_preset: "sample-sol", rule: "weekly_headroom", reason: "사용 여유를 확인합니다.", inputs_snapshot: {} }, created_at: "2026-10-06T03:30:12.418Z" },
      { id: 103, event_type: "generation_started", payload: { generation: 7, reason: "weekly_headroom", current: { model: "gpt-6.1-sol-preview-2026-09-30-long" } }, created_at: "2026-10-06T03:18:12.418Z" },
    ] : result === "no-decision" ? [
      { id: 103, event_type: "generation_started", payload: { generation: 7, reason: "weekly_headroom", current: { model: "gpt-6.1-sol-preview-2026-09-30-long" } }, created_at: "2026-10-06T03:18:12.418Z" },
      { id: 102, event_type: "complete", payload: { usage: { input_tokens: 8900, output_tokens: 1200 }, turn_cost_usd: 0.31 }, created_at: "2026-10-06T02:30:00.000Z" },
    ] : [];
    const eventTypes = url.searchParams.get("event_types")?.split(",");
    const debugKinds = url.searchParams.getAll("debug_kinds");
    const filtered = messages.filter((message) => {
      if (eventTypes && !eventTypes.includes(message.event_type)) return false;
      const kind = "kind" in message.payload ? message.payload.kind : undefined;
      if (debugKinds.length > 0 && (message.event_type !== "debug" || !debugKinds.includes(String(kind)))) return false;
      return true;
    });
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? null : Number(rawLimit);
    return Response.json({ messages: limit !== null && Number.isFinite(limit) ? filtered.slice(0, limit) : filtered, next_cursor: null });
  };

  return <div className="space-y-4">
    <SettingsDetailHeader title={resource.display_name ?? t("jobs.persistent.unnamed")} subtitle={resource.pas_kind === "team" ? t("jobs.persistent.team") : null} />
    {(["account", "display"] as const).map((section) => <PersistentSessionDetails
      key={section}
      resource={resource}
      draft={draft}
      pending={false}
      error={null}
      section={section}
      modelPresetCatalog={modelPresetCatalog}
      weeklyAvailability={modelAvailability}
      listAgents={listSampleAgents}
      onFieldChange={(field, value) => setDraft((current) => ({ ...current, [field]: value }))}
      onSave={() => undefined}
    />)}
    <section aria-label="다른 노드의 기본 모델">
      <h4 className="mb-2 text-sm font-medium">다른 노드의 기본 모델</h4>
      <PersistentSessionDetails
        resource={remoteResource}
        draft={remoteDraft}
        pending={false}
        error={null}
        section="account"
        modelPresetCatalog={modelPresetCatalog}
        weeklyAvailability={modelAvailability}
        listAgents={listSampleAgents}
        onFieldChange={(field, value) => setRemoteDraft((current) => ({ ...current, [field]: value }))}
        onSave={() => undefined}
      />
    </section>
    <section aria-label="추론 강도 없는 모델">
      <h4 className="mb-2 text-sm font-medium">추론 강도 없는 모델</h4>
      <PersistentSessionDetails
        resource={noEffortResource}
        draft={noEffortDraft}
        pending={false}
        error={null}
        section="account"
        modelPresetCatalog={modelPresetCatalog}
        weeklyAvailability={modelAvailability}
        listAgents={listSampleAgents}
        onFieldChange={(field, value) => setNoEffortDraft((current) => ({ ...current, [field]: value }))}
        onSave={() => undefined}
      />
    </section>
    <div className="grid gap-4">
      <section aria-label="값 있음">
        <h4 className="mb-2 text-sm font-medium">값 있음</h4>
        <PersistentSessionMonitoring sessionId={resource.session_id} nodeId="sample-node" request={monitorRequest("values")} />
      </section>
      <section aria-label="기록 없음">
        <h4 className="mb-2 text-sm font-medium">기록 없음</h4>
        <PersistentSessionMonitoring sessionId={resource.session_id} nodeId="sample-node" request={monitorRequest("empty")} />
      </section>
      <section aria-label="마지막 판단 있음">
        <h4 className="mb-2 text-sm font-medium">마지막 판단 있음</h4>
        <PersistentSessionMonitoring sessionId="components-pas-decision" nodeId="sample-node" request={monitorRequest("decision")} />
      </section>
      <section aria-label="마지막 판단 없음">
        <h4 className="mb-2 text-sm font-medium">마지막 판단 없음</h4>
        <PersistentSessionMonitoring sessionId="components-pas-no-decision" nodeId="sample-node" request={monitorRequest("no-decision")} />
      </section>
      <section aria-label="불러오는 중">
        <h4 className="mb-2 text-sm font-medium">불러오는 중</h4>
        <PersistentSessionMonitoring sessionId="components-pas-loading" nodeId="sample-node" request={monitorRequest("loading")} />
      </section>
      <section aria-label="조회 실패">
        <h4 className="mb-2 text-sm font-medium">조회 실패</h4>
        <PersistentSessionMonitoring sessionId="components-pas-failed" nodeId="sample-node" request={monitorRequest("error")} />
      </section>
    </div>
  </div>;
}
