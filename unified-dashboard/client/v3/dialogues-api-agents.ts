import { assemblyBundles, assemblyContexts, assemblyToolLimits } from "./agent-profile-assembly-fixture";
import { createAgentMcpSample } from "./dialogues-api-agent-mcp";
import { keepSampleOverrides, overrideSampleProfile } from "./dialogues-api-agent-overrides";

const query = () => new URLSearchParams(window.location.search);

const preset = (id: string, label: string, backend: string, extra: Record<string, unknown> = {}) =>
  ({ id, label, backend, available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, ...extra });

const longPresetId = "sample-preview-preset-with-a-very-long-identifier-2026-12-08-extended";

export function agentSampleModelPresets(nodeId: string, shared: readonly unknown[]): Response {
  if (nodeId !== "sample-usage-node") return Response.json({ model_presets: shared });
  if (query().get("presetState") === "failure") return Response.json({ detail: "모델 목록을 읽지 못했습니다." }, { status: 503 });
  return Response.json({ model_presets: [
    preset("sample-a", "Sample A", "claude", { available: false, reason: "not_authenticated", reason_label: "로그인 필요" }),
    preset("sample-flash", "Sample Flash", "claude", { available: false, reason: "quota_exhausted", reason_label: "월 한도 소진", reason_window: "monthly", resets_at: "2026-12-10T00:00:00.000Z" }),
    ...(query().has("longAgent") ? [preset(longPresetId, "긴 이름을 가진 검수용 모델 프리셋", "codex")] : []),
  ] });
}

const longConditionBundle = {
  bundle_id: "긴 조건", description: "견본", version: 1, created_at: "", updated_at: "",
  atom_contexts: [{ node_id: "10000000-0000-4000-8000-000000000006", depth: 1, applies_when: { source: ["browser", "slack", "soul-app"] } }],
};

export const agentSampleBundles = (): Record<string, any>[] =>
  structuredClone<Record<string, any>[]>([...assemblyBundles, ...(query().has("longChips") ? [longConditionBundle] : [])]);

const groupedToolLimits = () => ({
  ...structuredClone(assemblyToolLimits),
  allowed_tools: ["Read", "Grep", "Glob"],
  disallowed_tools: ["Write", "Edit", "NotebookEdit", "Bash(git push:*)", "Bash(rm -rf:*)", ...assemblyToolLimits.disallowed_tools],
});

export function createAgentProfilesSample(now: string, bundles: () => Record<string, unknown>[]) {
  const first: Record<string, any> = {
    agent_id: "agent-q",
    name: "검수 프로필",
    context_bundles: agentSampleBundles().map((bundle) => bundle.bundle_id),
    atom_contexts: assemblyContexts,
    effective_atom_contexts: [...agentSampleBundles().flatMap((bundle) => bundle.atom_contexts), ...assemblyContexts],
    default_preset: "sample-sol",
    aliases: [],
    has_portrait: false,
    portrait: null,
    version: 1,
    backend: "codex",
    model: "model-a",
    max_turns: 24,
    context_scope: "focused",
    dedicated_purpose: null,
    claude_auto_memory_enabled: true,
    requires_trusted_execution: false,
    node_bindings: [{ node_id: "sample-node", workspace_dir: "/workspace/a" }, { node_id: "node-b", workspace_dir: "/workspace/b" }],
    created_at: now,
    updated_at: now,
    ...(query().get("toolLimits") === "worst" ? structuredClone(assemblyToolLimits) : {}),
    ...(query().get("toolLimits") === "groups" ? groupedToolLimits() : {}),
  };
  let profiles: Record<string, any>[] = [
    first,
    { ...first, agent_id: "empty-sample", name: "소스 없는 프로필", context_bundles: [], atom_contexts: [], effective_atom_contexts: [] },
    ...(query().has("overrides") ? [overrideSampleProfile(first)] : []),
    ...(query().has("longAgent") ? [{
      ...first,
      agent_id: "sample-agent-with-a-very-long-identifier-for-narrow-width-review",
      name: "좁은 폭에서 줄임표와 줄바꿈을 확인하는 아주 긴 이름의 검수용 에이전트",
      default_preset: longPresetId,
    }] : []),
  ];

  const save = (agentId: string, body: Record<string, any>) => {
    const previous = profiles.find((profile) => profile.agent_id === agentId) ?? { ...first, agent_id: agentId, version: 0 };
    const merged: Record<string, any> = { ...previous, ...body, node_bindings: keepSampleOverrides(previous.node_bindings, body.node_bindings) };
    const effective = (merged.context_bundles as string[]).flatMap((id) => {
      const bundle = bundles().find((item) => item.bundle_id === id);
      return Array.isArray(bundle?.atom_contexts) ? bundle.atom_contexts : [];
    });
    const next: Record<string, any> = { ...merged, effective_atom_contexts: [...effective, ...merged.atom_contexts], version: previous.version + 1 };
    profiles = [...profiles.filter((profile) => profile.agent_id !== agentId), next]
      .sort((left, right) => String(left.agent_id).localeCompare(String(right.agent_id)));
    return next;
  };

  const mcp = createAgentMcpSample();

  return async function handle(path: string, method: string, body: Record<string, any>, search: URLSearchParams): Promise<Response> {
    if (path.startsWith("/api/mcp/")) return mcp(path, method, body, search);
    if (path === "/api/agent-profiles") {
      if (query().get("profileList") === "loading") await new Promise((resolve) => setTimeout(resolve, 5000));
      if (query().get("profileList") === "failure") return Response.json({ detail: "에이전트 목록을 불러오지 못했습니다." }, { status: 503 });
      return Response.json({ profiles });
    }
    const agentId = decodeURIComponent(path.split("/").pop()!);
    if (method === "PUT") {
      if (query().get("profileSave") === "failure") return Response.json({ detail: "프로필을 저장하지 못했습니다. 잠시 뒤 다시 시도하세요." }, { status: 500 });
      return Response.json(save(agentId, body));
    }
    if (method === "DELETE") {
      if (query().get("profileDelete") === "conflict") return Response.json({ code: "agent_profile_version_conflict" }, { status: 409 });
      profiles = profiles.filter((profile) => profile.agent_id !== agentId);
      return new Response(null, { status: 204 });
    }
    return Response.json(profiles.find((profile) => profile.agent_id === agentId) ?? first);
  };
}
