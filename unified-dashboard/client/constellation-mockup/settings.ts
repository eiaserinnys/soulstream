import { aggregate } from "@seosoyoung/soul-ui/lib/usage-stats-fixture-aggregate";
import { usageStatsDate, usageStatsRange } from "@seosoyoung/soul-ui/lib/usage-stats-format";
import type { UsageStatsOverview } from "../../../packages/wire-schema/src/session_statistics";
import { mockApi } from "../../mockups/_shell/mock-env";
import { createDialoguesApi } from "../v3/dialogues-api";

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const presets = ["A", "B", "C"].map(letter => ({
  id: "preset-" + letter.toLowerCase(), label: "Preset " + letter,
  backend: "claude", provider: "provider-a", model: "model-" + letter.toLowerCase(),
  available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
  supported_efforts: ["low", "medium", "high"], default_effort: "medium",
}));

function statistics(params: URLSearchParams): UsageStatsOverview {
  const now = new Date().toISOString();
  const today = usageStatsDate(now, timezone);
  const period = params.get("period");
  const range = usageStatsRange(period === "month" || period === "all" ? period : "week", params.get("anchor") ?? today, now, today, timezone);
  const { provider, model, backend, label } = presets[0];
  const record = {
    date: today, provider, model, backend, project_id: null,
    input_total: 960, output_total: 320, cache_read: 160, cache_write: 0, reasoning_output: 0,
    reference_cost_usd: 0.02, cache_read_cost_usd: 0, non_cache_cost_usd: 0.02,
  };
  const active = range.since <= today && today < range.effective_until;
  const totals = aggregate(active ? [record] : [], [], [], true);
  const byModel = params.has("provider");
  return {
    schema_version: 1, generated_at: now, as_of: now, range, totals,
    policies: { date_attribution: "recorded_terminal", project_attribution: "current_folder", price_version: "sample" },
    projection_status: { state: "ready", covered_since: today },
    by_model: active ? [{ ...totals, provider, backend, model: byModel ? model : null, attribution: byModel ? "model" : "provider" }] : [],
    by_project: active ? [{ ...totals, project_id: null, label: "미분류" }] : [],
    series: active ? [
      { bucket_start: range.bucket === "month" ? today.slice(0, 7) + "-01" : today, provider, model: byModel ? model : null, label, metrics: totals.metrics },
      { bucket_start: range.bucket === "month" ? today.slice(0, 7) + "-01" : today, project_id: null, label: "미분류", metrics: totals.metrics },
    ] : [],
    options: {
      providers: [{ provider, label: "Provider A" }], models: [{ provider, backend, model, label }],
      projects: [], project_roster: [], model_rosters: [{ provider, models: [model] }],
    },
  };
}

export function createSettings() {
  const { config } = createDialoguesApi();
  const [nodeId] = config.nodes.keys();
  mockApi({
    "GET /api/status": { atom_public_url: null, publish_origins: [], system_timezone: timezone },
    "GET /api/persistent-sessions": { sessions: [], total: 0, create_defaults: { node_id: nodeId } },
    [`GET /api/nodes/${nodeId}/model-presets`]: { model_presets: presets },
  });
  const settings = {
    "persistent-defaults": {
      model_preset: presets[0].id, reasoning_effort: "high",
      fallback_models: [{ model_preset: presets[1].id, reasoning_effort: null }],
    },
    summaries: { turn: { enabled: true, model_presets: [presets[1].id] }, session: { enabled: false, model_presets: [] } },
    "antigravity-backend": { enabled: false },
  };
  for (const [key, value] of Object.entries(settings)) {
    const endpoint = "/api/admin/settings/" + key;
    const payload = {
      value, version: 1, source: "settings",
      ...(key === "summaries" && { updated_at: null, updated_by: null, selectable_preset_ids: presets.map(p => p.id) }),
    };
    mockApi({
      ["GET " + endpoint]: payload,
      ["PUT " + endpoint]: ({ body }: { body: { value: typeof value } }) => {
        payload.value = body.value;
        payload.version++;
        return payload;
      },
    });
  }
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname === "/api/admin/settings/antigravity-backend") return fetch(input, init);
    if (url.pathname === "/api/session-statistics") return Response.json(statistics(url.searchParams));
    return config.request(input, init);
  };
  return { ...config, request };
}
