import { aggregate } from "@seosoyoung/soul-ui/lib/usage-stats-fixture-aggregate";
import { usageStatsDate, usageStatsRange } from "@seosoyoung/soul-ui/lib/usage-stats-format";
import type { ClaudeCentralSettings } from "@seosoyoung/soul-ui";
import type { UsageStatsDayDetail, UsageStatsOverview } from "../../../packages/wire-schema/src/session_statistics";
import { mockApi } from "../../mockups/_shell/mock-env";
import { claudeCentralSettingsPath } from "../lib/claude-auth-api";
import { createDialoguesApi, persistentSettingsStory } from "../v3/dialogues-api";

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const presets = ["A", "B", "C"].map(letter => ({
  id: "preset-" + letter.toLowerCase(), label: "Preset " + letter,
  backend: "claude", provider: "provider-a", model: "model-" + letter.toLowerCase(),
  available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
  supported_efforts: ["low", "medium", "high"], default_effort: "medium",
}));

function statistics(params: URLSearchParams, day?: string): UsageStatsOverview {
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
  const active = day ? day === today : range.since <= today && today < range.effective_until;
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

function dayDetail(date: string, params: URLSearchParams): UsageStatsDayDetail {
  const { schema_version, generated_at, as_of, totals, by_model, by_project } = statistics(params, date);
  const samples = totals.coverage.usage_complete_events;
  const tokens = totals.metrics.ordinary_input ?? 0;
  return {
    schema_version, date, generated_at, as_of, totals, by_model, by_project, tool_calls: samples * 3,
    input_material: {
      basis: "observed_input_material", unit: "approximate_tokens",
      estimate_method: "utf16_chars_div4_ceil_v1", method: "combined_visible",
      observed_chars_utf16: tokens * 4, observed_approximate_tokens: tokens,
      parts: samples ? [{
        category: "user_prompt", source_key: null, raw_chars_utf16: tokens * 4,
        approximate_tokens: tokens, share: 1, measurement: "estimate",
      }] : [],
      calibration: { status: "not_comparable", sample_count: 0, factor: null, reasons: [] },
      coverage: { complete_samples: samples, partial_samples: 0, manifest_only_samples: 0, missing_samples: 0 },
    },
  };
}

export function createSettings() {
  const { config } = createDialoguesApi();
  const [nodeId] = config.nodes.keys();
  const nodes: Record<string, boolean> = {};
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
    if (url.pathname === claudeCentralSettingsPath()) {
      if (init?.method === "PUT") Object.assign(nodes, JSON.parse(String(init.body)).nodes);
      return Response.json({
        default_receive: true, nodes,
        effective: Array.from(config.nodes, ([node_id, node]) => ({
          node_id, receive: nodes[node_id] ?? true, connected: node.status === "connected",
        })),
      } satisfies ClaudeCentralSettings);
    }
    if (/^\/api\/sessions\/[^/]+\/story$/.test(url.pathname)) return Response.json(persistentSettingsStory);
    if (url.pathname === "/api/session-statistics") return Response.json(statistics(url.searchParams));
    const day = url.pathname.match(/^\/api\/session-statistics\/days\/(\d{4}-\d{2}-\d{2})$/);
    if (day) return Response.json(dayDetail(day[1], url.searchParams));
    return config.request(input, init);
  };
  return { ...config, request };
}
