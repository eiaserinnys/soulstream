import { describe, expect, it, vi } from "vitest";
import { recurringJobTools, type McpToolName } from "@soulstream/mcp-contract";
import { PendingNodeCommandTimeoutError } from "../src/node/pending_commands.js";
import {
  AgentProfileVersionConflictError,
  type AgentProfileRecord,
  type AgentProfileRepository,
} from "../src/node/agent_profile_routes.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";
import { ModelPresetAvailabilityError, resolvePresetAvailability } from "../src/model/model_preset_availability.js";

// Same executeMcpTool/provider seam as mcp-external-llm.test.ts. No DB or live node.
const callerInfo = { source: "agent", agent_node: "node-test", agent_id: "codex-default", email: "owner@example.com" };
const context: McpCallContext = { principal: "internal", callerSessionId: "caller-sess-1", nodeId: "node-test", callerInfo };
const remote = { node_id: "node-remote", agent_id: "roselin_codex", prompt: "delegate", caller_session_id: "caller-sess-1" };
const createInput = { name: "music recommendation", prompt: "recommend music", idempotency_key: "recurring:create:1", timezone: "Asia/Seoul", schedule_expressions: ["0 9,12 * * 1-5"], node_id: "node-a", agent_id: "roselin", model_preset: null, folder_id: "folder-a", enabled: false };

function centralProfileStore() {
  const rows = new Map<string, AgentProfileRecord>();
  const repository: AgentProfileRepository = {
    snapshot: () => [...rows.values()],
    list: async () => [...rows.values()],
    get: async (agentId) => rows.get(agentId) ?? null,
    put: async (input) => {
      const current = rows.get(input.agentId);
      const conflict = input.expectedVersion === null
        ? current !== undefined
        : current?.version !== input.expectedVersion;
      if (conflict) throw new AgentProfileVersionConflictError(input.agentId);
      const record: AgentProfileRecord = {
        agentId: input.agentId,
        name: input.name,
        contextBundles: input.contextBundles,
        atomContexts: input.atomContexts,
        defaultPreset: input.defaultPreset,
        aliases: input.aliases,
        allowedTools: input.allowedTools,
        disallowedTools: input.disallowedTools,
        claudePermissionMode: input.claudePermissionMode,
        hasPortrait: false,
        portrait: null,
        version: (current?.version ?? 0) + 1,
        createdAt: current?.createdAt ?? "2026-11-16T00:00:00.000Z",
        updatedAt: "2026-11-16T00:00:00.000Z",
      };
      rows.set(record.agentId, record);
      return record;
    },
    delete: async (agentId, expectedVersion) => {
      const current = rows.get(agentId);
      if (current === undefined) return false;
      if (current.version !== expectedVersion) throw new AgentProfileVersionConflictError(agentId);
      rows.delete(agentId);
      return true;
    },
  };
  return {
    rows,
    deps: {
      repository,
      bundleRepository: { list: async () => [{ bundleId: "bundle-a" }] } as never,
      modelCatalog: { snapshot: () => ({ presets: [{ id: "preset-a" }] }) } as never,
    },
  };
}

type CentralProfileStore = ReturnType<typeof centralProfileStore>;

function seedCentralProfile(store: CentralProfileStore, overrides: Partial<AgentProfileRecord> = {}): AgentProfileRecord {
  const record: AgentProfileRecord = {
    agentId: "roselin",
    name: "로젤린",
    contextBundles: ["bundle-a"],
    atomContexts: [],
    defaultPreset: "preset-a",
    aliases: [],
    allowedTools: null,
    disallowedTools: null,
    claudePermissionMode: null,
    hasPortrait: false,
    portrait: null,
    version: 1,
    createdAt: "2026-11-15T00:00:00.000Z",
    updatedAt: "2026-11-15T00:00:00.000Z",
    ...overrides,
  };
  store.rows.set(record.agentId, record);
  return record;
}

function fixture() {
  const prepare = vi.fn(async ({ body }: { body: Record<string, unknown> }) => ({ payload: body }));
  const createSession = vi.fn((_payload: unknown) => ({ node: { nodeId: "node-remote" } }));
  const send = vi.fn(async () => ({ type: "session_created" }));
  const profiles = {
    listAgentProfiles: vi.fn(async () => ({})),
    planAgentProfileUpdate: vi.fn(async () => ({})), applyAgentProfileUpdate: vi.fn(async () => ({})),
    listAgentsConfigSnapshots: vi.fn(async () => ({})), rollbackAgentsConfig: vi.fn(async () => ({})),
  };
  const central = centralProfileStore();
  const readSession = vi.fn(async () => ({ folder_id: "caller-folder" }));
  const waitForNode = vi.fn(async (_nodeId: string) => {});
  const options = { cluster: {
    sessions: { router: { createSession, waitForNode }, bridge: { sendPendingCommand: send }, createSessionLifecycle: { prepare } },
    nodeAgentProfiles: { provider: profiles, modelPresetProvider: { listForNode: vi.fn(() => undefined) } },
    centralAgentProfiles: central.deps,
    readSession, logger: { warn: vi.fn() },
  } } as unknown as McpHostOptions;
  const call = (name: McpToolName, args: Record<string, unknown>, c = context) => executeMcpTool(options, name, args, c);
  return { options, call, prepare, createSession, waitForNode, send, profiles, readSession, central };
}

describe("list_node_model_presets", () => {
  const fullPresets = () => [
    { id: "kimi-3", label: "Kimi - 3", backend: "claude", available: false, reason: "env_unresolved", reason_label: "키 미설정", resets_at: null, usage_warning: false, weekly_headroom: null },
    { id: "claude-opus", label: "Claude - Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: true, supported_efforts: ["low", "high"], default_effort: "high", weekly_headroom: { status: "ok", headroom: -10.5, remaining_percent: 83, window_remaining_percent: 93.5, resets_at: "2026-08-03T16:00:00.000Z", observed_at: "2026-07-28T03:00:00.000Z", quota_label: "7일", blocking_quota: null }, account_pool: { available_count: 3, total_count: 3, accounts: [{ id: "a", email: "x@y" }] } },
  ];
  const compactOpus = { id: "claude-opus", label: "Claude - Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: true, supported_efforts: ["low", "high"], default_effort: "high", weekly_headroom: { status: "ok", headroom: -10.5, remaining_percent: 83, window_remaining_percent: 93.5, resets_at: "2026-08-03T16:00:00.000Z", quota_label: "7일", blocking_quota: null }, account_pool: { available_count: 3, total_count: 3 } };
  const listPresets = async (presets: unknown[], args: Record<string, unknown>) => {
    const f = fixture();
    f.options.cluster.nodeAgentProfiles.modelPresetProvider = { listForNode: () => presets as never };
    const result = await f.call("list_node_model_presets", { node_id: "node-remote", ...args });
    return "structuredContent" in result ? result.structuredContent : result;
  };
  it("detail: true는 오케스트레이터의 노드별 가용성 응답을 그대로 반환", async () => {
    const presets = fullPresets();
    expect(await listPresets(presets, { detail: true })).toEqual({ model_presets: presets });
  });
  it("기본 호출은 계정 목록과 관측 시각을 빼고 판단 칸만 반환", async () => {
    expect(await listPresets(fullPresets(), {})).toEqual({ model_presets: [
      { id: "kimi-3", label: "Kimi - 3", backend: "claude", available: false, reason: "env_unresolved", reason_label: "키 미설정", resets_at: null, usage_warning: false, weekly_headroom: null },
      compactOpus,
    ] });
  });
  it("화면용 한도 창과 한도 이름은 기본 응답에 싣지 않는다", async () => {
    const preset = resolvePresetAvailability("node-remote",
      { id: "claude-opus", label: "Claude - Opus", backend: "claude", available: true, usage_provider: "claude" },
      { generatedAt: "2026-07-28T03:00:00.000Z", collectedAt: null, nodes: [] },
      new Date("2026-07-28T03:00:00.000Z"),
      { rejectedUntil: "2099-01-01T00:00:00.000Z", rateLimitType: "five_hour", observedAt: "2026-07-28T03:00:00.000Z" });
    expect(preset).toMatchObject({ reason_window: "five_hour", quota_label: null });
    const listed = await listPresets([preset], {}) as { model_presets: Record<string, unknown>[] };
    expect(listed.model_presets[0]).toEqual({ id: "claude-opus", label: "Claude - Opus", backend: "claude", available: false,
      reason: "limit_rejected", reason_label: "5시간 한도 거부 중", resets_at: "2099-01-01T00:00:00.000Z", usage_warning: false,
      weekly_headroom: expect.anything() });
  });
  it("소진된 OpenCode Go 프리셋을 사용 불가로 반환한다", async () => {
    const now = new Date("2026-07-28T03:00:00.000Z");
    const preset = resolvePresetAvailability(
      "node-remote",
      { id: "go", label: "Go", backend: "claude", available: true, usage_provider: "opencode_go" },
      {
        generatedAt: now.toISOString(), collectedAt: now.toISOString(),
        nodes: [{
          nodeId: "node-remote", fetchedAt: now.toISOString(), stale: false, staleSince: null,
          providers: {
            claude: null, codex: null, antigravity: null,
            opencode_go: {
              status: "auto", weeklyRemainingPercent: 50, weeklyResetAt: null,
              shortRemainingPercent: 50, shortResetAt: null, stale: false, fetchedAt: now.toISOString(),
              quotas: [{ id: "monthly", label: "월", window: "monthly", model: null, remainingPercent: 0,
                resetAt: now.getTime() / 1000 + 3600 }],
            },
          },
        }],
      },
      now,
    );
    const listed = await listPresets([preset], {}) as { model_presets: Record<string, unknown>[] };
    expect(listed.model_presets[0]).toMatchObject({ id: "go", available: false, reason: "quota_exhausted" });
  });
  it("preset_ids로 고른 항목만 반환", async () => {
    expect(await listPresets(fullPresets(), { preset_ids: ["claude-opus"] })).toEqual({ model_presets: [compactOpus] });
  });
  it("preset_ids 가운데 없는 id는 unknown_preset_ids로 알린다", async () => {
    expect(await listPresets(fullPresets(), { preset_ids: ["claude-opus", "no-such"] })).toEqual({ model_presets: [compactOpus], unknown_preset_ids: ["no-such"] });
  });
  it("미연결 노드는 노드 이름 확인 안내를 MCP 오류로 반환", async () => {
    expect(await fixture().call("list_node_model_presets", { node_id: "missing-node" })).toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining("노드 'missing-node'를 찾을 수 없거나 연결되어 있지 않습니다") } });
  });
  it("노드 등록을 기다린 뒤 모델 프리셋을 조회한다", async () => {
    const f = fixture();
    let registerNode!: () => void;
    let connected = false;
    const presets = [{ id: "late-preset" }];
    const listForNode = vi.fn(() => connected ? presets as never : undefined);
    f.options.cluster.nodeAgentProfiles.modelPresetProvider = { listForNode };
    f.waitForNode.mockImplementation(() => new Promise<void>((resolve) => {
      registerNode = () => { connected = true; resolve(); };
    }));

    const result = f.call("list_node_model_presets", { node_id: "node-late" });
    expect(f.waitForNode).toHaveBeenCalledOnce();
    expect(f.waitForNode).toHaveBeenCalledWith("node-late");
    expect(listForNode).not.toHaveBeenCalled();
    registerNode();
    expect(await result).toMatchObject({ structuredContent: { model_presets: presets } });
    expect(listForNode).toHaveBeenCalledOnce();
    expect(listForNode).toHaveBeenCalledWith("node-late");
  });
});

describe("create_remote_agent_session", () => {
  it("원격 세션 요청에는 worktree와 소유권 검증 caller를 싣지 않는다", async () => {
    const f = fixture();
    expect((await f.call("create_remote_agent_session", { ...remote, worktree_id: "22222222-2222-4222-8222-222222222222" })).isError).not.toBe(true);
    const body = f.prepare.mock.calls[0]![0].body;
    expect(body).toMatchObject({ nodeId: "node-remote" });
    expect(body).not.toHaveProperty("worktree_id");
    expect(body).not.toHaveProperty("worktree_actor_session_id");
  });
  it("목록에 없는 agent_id의 판정은 alias를 아는 세션 생성 정본에 맡긴다", async () => {
    const f = fixture();
    f.createSession.mockImplementation(() => { throw new Error("agent_id를 찾을 수 없습니다: roselin"); });
    expect(await f.call("create_remote_agent_session", { ...remote, agent_id: "roselin" })).toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining("agent_id를 찾을 수 없습니다: roselin") } });
    expect(f.profiles.listAgentProfiles).not.toHaveBeenCalled();
    expect(f.createSession).toHaveBeenCalledOnce();
  });
  it("프로필 목록에 광고되지 않은 alias도 세션 생성 정본에 그대로 전달한다", async () => {
    const f = fixture();
    expect((await f.call("create_remote_agent_session", remote)).isError).not.toBe(true);
    expect(f.prepare.mock.calls[0]![0].body.profile).toBe("roselin_codex");
    expect(f.profiles.listAgentProfiles).not.toHaveBeenCalled();
    expect(f.createSession).toHaveBeenCalledOnce();
  });
  it("잘못된 원격 preset 오류에 노드별 조회 도구 힌트를 제공", async () => {
    const f = fixture();
    f.createSession.mockImplementation(() => { throw new ModelPresetAvailabilityError("MODEL_PRESET_NOT_FOUND", "Model preset 'opus' is not advertised by node node-remote"); });
    expect(await f.call("create_remote_agent_session", { node_id: "node-remote", prompt: "delegate", model_preset: "opus", caller_session_id: "caller-sess-1" })).toMatchObject({ isError: true, structuredContent: { error: "Model preset 'opus' is not advertised by node node-remote. Call list_node_model_presets with node_id 'node-remote' to list valid preset ids." } });
  });
  it("agent_id가 정확히 일치하면 추가 조회 없이 세션 생성 정본에 전달한다", async () => {
    const f = fixture();
    expect((await f.call("create_remote_agent_session", { ...remote, folder_id: "folder-1", notify_completion: false, model_preset: "codex-5.6-sol" })).isError).not.toBe(true);
    expect(f.prepare.mock.calls[0]![0].body).toMatchObject({ profile: "roselin_codex", nodeId: "node-remote", folderId: "folder-1", model_preset: "codex-5.6-sol", caller_session_id: "caller-sess-1", notify_completion: false, caller_info: callerInfo });
    expect(f.profiles.listAgentProfiles).not.toHaveBeenCalled();
    expect(f.createSession).toHaveBeenCalledOnce();
  });
  it("MCP 요청 header의 caller id로 remote caller_session_id와 caller_info를 전달한다", async () => {
    const f = fixture();
    const { caller_session_id: _caller, ...args } = remote;
    expect((await f.call("create_remote_agent_session", args)).isError).not.toBe(true);
    expect(f.prepare.mock.calls[0]![0].body).toMatchObject({ caller_session_id: "caller-sess-1", folderId: "caller-folder", caller_info: callerInfo });
  });
  it("명시 caller_session_id가 MCP 요청 header보다 우선한다", async () => {
    const f = fixture();
    expect((await f.call("create_remote_agent_session", remote, { ...context, callerSessionId: "stale-header-sess" })).isError).not.toBe(true);
    expect(f.prepare.mock.calls[0]![0].body).toMatchObject({ caller_session_id: "caller-sess-1", folderId: "caller-folder" });
    expect(f.readSession).toHaveBeenCalledWith("caller-sess-1");
  });
  it("folder_id를 명시하지 않으면 caller session 폴더를 remote body에 상속한다", async () => {
    const f = fixture();
    expect((await f.call("create_remote_agent_session", remote)).isError).not.toBe(true);
    expect(f.prepare.mock.calls[0]![0].body.folderId).toBe("caller-folder");
  });
  it("notify_completion=false도 caller의 폴더와 provenance를 remote body에 보존한다", async () => {
    const f = fixture(); f.readSession.mockResolvedValue({ folder_id: "root" });
    expect((await f.call("create_remote_agent_session", { ...remote, notify_completion: false })).isError).not.toBe(true);
    const body = f.prepare.mock.calls[0]![0].body;
    expect(body).toMatchObject({ folderId: "root", notify_completion: false, caller_session_id: "caller-sess-1", caller_info: callerInfo });
    expect(body).not.toHaveProperty("container");
  });
  it("folder_id=null은 caller folder 상속 없이 root 의도로 전달한다", async () => {
    const f = fixture();
    expect((await f.call("create_remote_agent_session", { ...remote, folder_id: null })).isError).not.toBe(true);
    expect(f.prepare.mock.calls[0]![0].body.folderId).toBeNull();
    expect(f.readSession).not.toHaveBeenCalled();
  });
  it("caller id를 알 수 없으면 remote orphan 세션을 만들지 않는다", async () => {
    const f = fixture();
    const { caller_session_id: _caller, ...args } = remote;
    expect(await f.call("create_remote_agent_session", args, { ...context, callerSessionId: null })).toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining("caller_session_id") } });
    expect(f.createSession).not.toHaveBeenCalled();
  });
  it("생성 ack이 유실되고 세션 행도 없으면 만들어지지 않았다는 말과 agent_session_id를 보인다", async () => {
    const f = fixture();
    const sessions = f.options.cluster.sessions as unknown as Record<string, unknown>;
    sessions.waitForCreatedSession = async () => false;
    sessions.findSessionOwnerNodeId = async () => null;
    f.send.mockImplementation(() => {
      throw new PendingNodeCommandTimeoutError({ commandType: "create_session", requestId: "req-1", timeoutMs: 30_000 });
    });
    const result = await f.call("create_remote_agent_session", remote);
    expect(result).toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining("Session was not created as of this check") } });
    expect(result).toMatchObject({ structuredContent: { error: expect.stringContaining("agent_session_id=") } });
  });
  it("생성 여부를 조회할 수 없으면 확인하지 못했다는 말과 agent_session_id를 보인다", async () => {
    const f = fixture();
    const sessions = f.options.cluster.sessions as unknown as Record<string, unknown>;
    sessions.waitForCreatedSession = async () => false;
    f.send.mockImplementation(() => {
      throw new PendingNodeCommandTimeoutError({ commandType: "create_session", requestId: "req-1", timeoutMs: 30_000 });
    });
    const result = await f.call("create_remote_agent_session", remote);
    expect(result).toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining("Session creation could not be confirmed") } });
    expect(result).toMatchObject({ structuredContent: { error: expect.stringContaining("agent_session_id=") } });
  });
  it("dedicated external ingress는 부모 없이 remote session에 external-llm을 전달한다", async () => {
    const f = fixture();
    const externalInfo = { source: "external-llm", agent_node: "node-test", display_name: "External LLM", user_id: null, avatar_url: null };
    expect((await f.call("create_remote_agent_session", { ...remote, prompt: "external remote delegation", caller_session_id: "spoofed-session" }, { ...context, principal: "external", callerInfo: externalInfo })).isError).not.toBe(true);
    const body = f.prepare.mock.calls[0]![0].body;
    expect(body).not.toHaveProperty("caller_session_id");
    expect(body.caller_info).toEqual(externalInfo);
  });
});

describe("remote agent config tools", () => {
  it("proxies read-only profile update planning to the orchestrator node provider", async () => {
    const f = fixture();
    const result = { ok: true, config_path: "/srv/agents.yaml", changed: true, semantic_changes: [{ op: "add_agent", agent_id: "codex-default", before: null, after: { id: "codex-default", name: "Codex Planned", backend: "codex", workspace_dir: "/tmp/codex" } }], text_diff_included: true, diff: "--- agents.yaml\n+++ agents.yaml\n", comment_preservation: "not_preserved" };
    f.profiles.planAgentProfileUpdate.mockResolvedValue(result);
    const profile = result.semantic_changes[0]!.after;
    expect(await f.call("plan_remote_agent_profile_update", { node_id: "node-remote", create_if_missing: true, include_text_diff: true, profile })).toMatchObject({ structuredContent: result });
    expect(f.profiles.planAgentProfileUpdate).toHaveBeenCalledWith("node-remote", { profile: expect.objectContaining(profile), createIfMissing: true, includeTextDiff: true });
  });
  it("passes partial profile patches, including null, through both remote tools", async () => {
    const f = fixture();
    const profile = { id: "codex-default", name: "Changed", model: null };
    for (const [name, method] of [
      ["plan_remote_agent_profile_update", f.profiles.planAgentProfileUpdate],
      ["apply_remote_agent_profile_update", f.profiles.applyAgentProfileUpdate],
    ] as const) {
      await f.call(name, { node_id: "node-remote", profile });
      expect(method).toHaveBeenCalledWith("node-remote", expect.objectContaining({ profile }));
    }
  });
  it("apply_remote_agent_profile_update proxies write request with checksum guard", async () => {
    const f = fixture();
    const result = { ok: true, changed: true, snapshot_path: "/srv/snap.yaml", config_checksum: "next-checksum", base_config_checksum: "base-checksum", semantic_changes: [{ op: "replace_agent", agent_id: "codex-default" }], text_diff_included: false, diff: "", reload_ok: true };
    f.profiles.applyAgentProfileUpdate.mockResolvedValue(result);
    const profile = { id: "codex-default", name: "Codex Applied", backend: "codex", workspace_dir: "/tmp/codex" };
    expect(await f.call("apply_remote_agent_profile_update", { node_id: "node-remote", create_if_missing: true, expected_config_checksum: "base-checksum", profile })).toMatchObject({ structuredContent: result });
    expect(f.profiles.applyAgentProfileUpdate).toHaveBeenCalledWith("node-remote", { profile: expect.objectContaining(profile), createIfMissing: true, includeTextDiff: false, expectedConfigChecksum: "base-checksum" });
  });
  it("list_remote_agents_config_snapshots proxies snapshot inventory request", async () => {
    const f = fixture(); const result = { ok: true, snapshots: [{ snapshot_id: "snap.yaml", snapshot_path: "/srv/snap.yaml" }] };
    f.profiles.listAgentsConfigSnapshots.mockResolvedValue(result);
    expect(await f.call("list_remote_agents_config_snapshots", { node_id: "node-remote" })).toMatchObject({ structuredContent: result });
    expect(f.profiles.listAgentsConfigSnapshots).toHaveBeenCalledWith("node-remote");
  });
  it("rollback_remote_agents_config proxies snapshot id rollback request", async () => {
    const f = fixture(); const result = { ok: true, changed: true, snapshot_path: "/srv/pre-rollback.yaml", config_checksum: "restored-checksum", reload_ok: true };
    f.profiles.rollbackAgentsConfig.mockResolvedValue(result);
    expect(await f.call("rollback_remote_agents_config", { node_id: "node-remote", snapshot_id: "snap.yaml", include_text_diff: true })).toMatchObject({ structuredContent: result });
    expect(f.profiles.rollbackAgentsConfig).toHaveBeenCalledWith("node-remote", { snapshotId: "snap.yaml", snapshotPath: undefined, includeTextDiff: true });
  });
});

describe("central agent profile tools", () => {
  it("reads one central row, reports a missing row, and lists row summaries", async () => {
    const f = fixture();
    seedCentralProfile(f.central);
    expect(await f.call("get_central_agent_profile", { agent_id: "roselin" })).toMatchObject({
      structuredContent: {
        exists: true, agent_id: "roselin", name: "로젤린", default_preset: "preset-a",
        context_bundles: ["bundle-a"], has_portrait: false, version: 1,
      },
    });
    expect(await f.call("get_central_agent_profile", { agent_id: "missing" }))
      .toMatchObject({ structuredContent: { exists: false } });
    expect(await f.call("get_central_agent_profile", {})).toMatchObject({
      structuredContent: { profiles: [{
        agent_id: "roselin", name: "로젤린", default_preset: "preset-a", version: 1,
        updated_at: "2026-11-15T00:00:00.000Z",
      }] },
    });
  });

  it("updates only supplied fields and creates a new row when expected_version is null", async () => {
    const f = fixture();
    seedCentralProfile(f.central);
    expect(await f.call("update_central_agent_profile", { agent_id: "roselin", expected_version: 1, name: "로젤린 (중앙)" }))
      .toMatchObject({ structuredContent: {
        name: "로젤린 (중앙)", default_preset: "preset-a", context_bundles: ["bundle-a"], version: 2,
      } });
    expect(await f.call("update_central_agent_profile", { agent_id: "new-agent", expected_version: null }))
      .toMatchObject({ isError: true, structuredContent: { error: "name is required" } });
    expect(await f.call("update_central_agent_profile", {
      agent_id: "new-agent", expected_version: null, name: "새 프로필", default_preset: null,
    })).toMatchObject({ structuredContent: {
      agent_id: "new-agent", name: "새 프로필", default_preset: null,
      aliases: [], atom_contexts: [], context_bundles: [], version: 1,
    } });
  });

  it("keeps omitted tool restriction fields, clears null ones, and overwrites with arrays", async () => {
    const f = fixture();
    seedCentralProfile(f.central);
    const fields = { allowed_tools: ["Read"], disallowed_tools: ["Bash"], claude_permission_mode: "plan" };
    expect(await f.call("update_central_agent_profile", { agent_id: "roselin", expected_version: 1, ...fields }))
      .toMatchObject({ structuredContent: fields });
    expect(await f.call("update_central_agent_profile", { agent_id: "roselin", expected_version: 2, name: "x" }))
      .toMatchObject({ structuredContent: fields });
    expect(await f.call("update_central_agent_profile", {
      agent_id: "roselin", expected_version: 3, allowed_tools: null, disallowed_tools: [], claude_permission_mode: null,
    })).toMatchObject({ structuredContent: { allowed_tools: null, disallowed_tools: [], claude_permission_mode: null } });
    expect(await f.call("get_central_agent_profile", { agent_id: "roselin" }))
      .toMatchObject({ structuredContent: { allowed_tools: null, disallowed_tools: [], claude_permission_mode: null } });
  });

  it("rejects unknown context bundles and unknown model presets", async () => {
    const f = fixture();
    seedCentralProfile(f.central);
    expect(await f.call("update_central_agent_profile", { agent_id: "roselin", expected_version: 1, context_bundles: ["missing-bundle"] }))
      .toMatchObject({ isError: true, structuredContent: { error: "unknown context bundles: missing-bundle" } });
    expect(await f.call("update_central_agent_profile", { agent_id: "roselin", expected_version: 1, default_preset: "missing-preset" }))
      .toMatchObject({ isError: true, structuredContent: { error: "unknown model presets: missing-preset", code: "MODEL_PRESET_NOT_FOUND" } });
  });

  it("answers a stale expected_version with the current version", async () => {
    const f = fixture();
    seedCentralProfile(f.central);
    expect(await f.call("update_central_agent_profile", { agent_id: "roselin", expected_version: 7, name: "x" }))
      .toMatchObject({ isError: true, structuredContent: {
        code: "agent_profile_version_conflict", details: { current_version: 1 },
      } });
  });

  it("deletes a row by version and refuses a stale delete", async () => {
    const f = fixture();
    seedCentralProfile(f.central);
    expect(await f.call("delete_central_agent_profile", { agent_id: "roselin", expected_version: 7 }))
      .toMatchObject({ isError: true, structuredContent: {
        code: "agent_profile_version_conflict", details: { current_version: 1 },
      } });
    expect(await f.call("delete_central_agent_profile", { agent_id: "roselin", expected_version: 1 }))
      .toMatchObject({ structuredContent: { agent_id: "roselin", deleted: true } });
    expect(await f.call("get_central_agent_profile", { agent_id: "roselin" }))
      .toMatchObject({ structuredContent: { exists: false } });
  });
});

it("proxies orchestrator aggregate without colliding with self reflect_brief", async () => {
  const f = fixture();
  f.options.cluster.cogito = { provider: { listConnectedNodes: () => [{ id: "node-remote", host: "node", port: 4105, capabilities: { reflect_brief: true } }] }, briefCollector: { reflectBrief: async () => ({ brief: { kind: "compact_aggregate" } }) }, searchProvider: {} as never };
  expect(await f.call("reflect_cluster_brief", {})).toMatchObject({ structuredContent: { schema_version: "soulstream.reflect.aggregate.v1", kind: "orchestrator_node_brief_aggregate", nodes: [expect.objectContaining({ node_id: "node-remote", status: "ok" })] } });
});

it("rejects every recurring operation for an untrusted external caller", async () => {
  const f = fixture();
  const required = { job_id: "job-1", expected_version: 1, ...createInput, run_at: "2026-09-29T09:00:00+09:00" };
  for (const name of Object.keys(recurringJobTools) as Array<keyof typeof recurringJobTools>) {
    expect(await f.call(name, { ...required, caller_session_id: "also-spoofed" }, { ...context, principal: "external", callerSessionId: "spoofed-session" })).toMatchObject({ isError: true, structuredContent: { error: "Recurring-job tools require a registered external agent." } });
  }
});

it("does not call policy provider for external or missing caller, and surfaces host admin refusal", async () => {
  const f = fixture();
  const resolveCaller = vi.fn(async () => ({ ownerEmail: "not-admin@example.com", purpose: null }));
  f.options.cardOrchestration = { resolveCaller, isAdminEmail: async () => false } as never;
  expect((await f.call("get_card_orchestration_settings", {}, { ...context, principal: "external", callerSessionId: "spoofed" })).isError).toBe(true);
  expect((await f.call("get_card_orchestration_settings", {}, { ...context, callerSessionId: null })).isError).toBe(true);
  expect(resolveCaller).not.toHaveBeenCalled();
  expect((await f.call("get_card_orchestration_settings", {}, { ...context, callerSessionId: "native-caller" })).isError).toBe(true);
  expect(resolveCaller).toHaveBeenCalledOnce();
});

it("binds policy operations to the request session header and rejects a spoofed explicit administrator session", async () => {
  const f = fixture();
  const resolveCaller = vi.fn(async () => ({ ownerEmail: "admin@example.com", purpose: null }));
  const get = vi.fn(async () => ({ version: 1 }));
  f.options.cardOrchestration = { resolveCaller, get, isAdminEmail: async () => true } as never;
  expect((await f.call("get_card_orchestration_settings", { caller_session_id: "different-admin" }, { ...context, callerSessionId: "real-header" })).isError).toBe(true);
  expect(resolveCaller).not.toHaveBeenCalled();
  expect((await f.call("get_card_orchestration_settings", { caller_session_id: "real-header" }, { ...context, callerSessionId: "real-header" })).isError).not.toBe(true);
  expect(resolveCaller).toHaveBeenCalledWith("real-header");
});

it("uses the verified normal caller-session actor for query, creation, and update", async () => {
  const f = fixture();
  const list = vi.fn(async () => []);
  const create = vi.fn(async () => ({ jobId: "job-1" }));
  const update = vi.fn(async () => ({ jobId: "job-1", version: 2 }));
  f.options.recurringJobs = { service: { list, create, update } } as never;
  f.options.resolveSessionOwner = vi.fn(async () => ({ ownerEmail: "owner@example.com", callerInfo }));
  const c = { ...context, callerSessionId: "caller-session", callerInfo: { email: "unverified@example.com" } };
  expect((await f.call("list_recurring_jobs", {}, c)).isError).not.toBe(true);
  expect(await f.call("create_recurring_job", createInput, c)).toMatchObject({ structuredContent: { job: { job_id: "job-1" } } });
  expect(await f.call("update_recurring_job", { job_id: "job-1", expected_version: 1, enabled: true }, c)).toMatchObject({ structuredContent: { job: { job_id: "job-1", version: 2 } } });
  const actor = { ownerEmail: "owner@example.com", actorId: "caller-session", source: "agent", callerInfo: { email: "owner@example.com" } };
  expect(list).toHaveBeenCalledWith(actor, false);
  expect(create).toHaveBeenCalledWith(actor, expect.objectContaining({ name: "music recommendation", idempotencyKey: "recurring:create:1", enabled: false }));
  expect(update).toHaveBeenCalledWith(actor, "job-1", { expectedVersion: 1, enabled: true });
  expect(f.options.resolveSessionOwner).toHaveBeenCalledWith("caller-session");
});

describe("event ingress observability tools", () => {
  it("maps dead-letter arguments and returns the store result", async () => {
    const f = fixture();
    const listDeadLetters = vi.fn(async () => ({
      items: [], next_cursor: null, total_matched: 0,
      counts: { dead_lettered: 0, retrying: 0 }, unreadable_count: 0, directory_exists: true,
    }));
    f.options.cluster.eventIngress = { listDeadLetters };
    expect(await f.call("list_event_ingress_dead_letters", {
      state: "retrying", node_id: "node-a", limit: 5,
      since: "2026-11-17T00:00:00.000Z", cursor: "2026-11-17T00:00:00.000Z|dead",
    })).toMatchObject({ structuredContent: { directory_exists: true } });
    expect(listDeadLetters).toHaveBeenCalledWith({
      state: "retrying", nodeId: "node-a", limit: 5,
      since: "2026-11-17T00:00:00.000Z", cursor: "2026-11-17T00:00:00.000Z|dead",
    });
  });
  it("forwards latency window and node filters and returns the host result", async () => {
    const f = fixture();
    const result = {
      window: { since: "2026-11-15T00:00:00.000Z", until: "2026-11-17T00:00:00.000Z" },
      overall: { count: 0, p50_ms: null, p90_ms: null, p99_ms: null, max_ms: null },
      by_node: [], slowest: [],
    };
    const deliveryLatency = vi.fn(async () => result);
    f.options.cluster.eventIngress = { listDeadLetters: vi.fn(), deliveryLatency } as never;
    const input = { since: result.window.since, until: result.window.until, node_id: "node-a" };
    expect(await f.call("get_event_ingress_delivery_latency", input)).toMatchObject({ structuredContent: result });
    expect(deliveryLatency).toHaveBeenCalledWith(input);
  });
  it("reports an unconfigured host instead of guessing", async () => {
    const f = fixture();
    expect(await f.call("get_event_ingress_delivery_latency", {}))
      .toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining("not configured") } });
  });
});
