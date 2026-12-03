/**
 * agents.yaml 도구 — agent profile 정본을 MCP에서 읽고 편집한다.
 *
 * 파일 쓰기 후 AgentProfileSource가 YAML과 DB overlay를 합쳐 registry를 재구성한다.
 * 이미 실행 중인 세션은 시작 당시 profile을 유지한다.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  AgentConfigService,
  toAgentConfigSemanticChangeWire,
} from "../../agent_config_service.js";
import { AgentAtomContextSchema, AgentProfilePatchSchema } from "@soulstream/agent-profile-contract";
import { McpConfigService } from "../../mcp_config_service.js";
import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import type { McpRuntime } from "../runtime.js";
import { setCentralAgentBinding } from "./central_agent_binding.js";

export function registerAgentConfigTools(
  server: McpServer,
  runtime: McpRuntime,
): void {
  const mcpConfig = runtime.mcpConfigService ?? new McpConfigService({
    agentsConfigPath: runtime.agentsConfigPath,
  });
  const agentConfig = runtime.agentConfigService ?? new AgentConfigService({
    configPath: runtime.agentsConfigPath,
    agentRegistry: runtime.agentRegistry,
    profileSource: runtime.agentProfileSource,
    profileResolver: (profiles) => mcpConfig.resolveProfiles(profiles),
    isDbIdentityOwnedProfile: runtime.agentProfileSource?.isDbIdentityOwnedProfile
      ?.bind(runtime.agentProfileSource),
  });

  server.registerTool(
    "get_agents_config",
    {
      description:
        "agents.yaml 설정 조회. include_raw=true면 원본 YAML도 반환한다.",
      inputSchema: {
        include_raw: z.boolean().default(false),
      },
    },
    async ({ include_raw }) => {
      try {
        const { raw, parsed } = agentConfig.readRaw();
        const resolutions = runtime.agentProfileSource
          ? await runtime.agentProfileSource.list()
          : [];
        const resolutionById = new Map(resolutions.map((resolution) => [
          resolution.profile.id,
          resolution,
        ]));
        return jsonResult({
          config_path: runtime.agentsConfigPath,
          agents: parsed.agents.map((yamlProfile) => {
            const resolution = resolutionById.get(yamlProfile.id);
            const identity = resolution?.source === "db"
              ? {
                  name: resolution.profile.name,
                  atom_contexts: resolution.profile.atom_contexts,
                  aliases: resolution.profile.aliases,
                  default_preset: resolution.profile.default_preset,
                  ...Object.fromEntries(
                    (runtime.agentProfileSource?.centralToolRestrictionFields?.(yamlProfile.id) ?? [])
                      .map((field) => [field, resolution.profile[field]]),
                  ),
                }
              : {};
            const { mcp_profile: _yamlMcpProfile, ...yamlWithoutMcp } = yamlProfile;
            const effectiveMcp = mcpConfig.effectiveAgentMcpProfileId(yamlProfile);
            return {
              ...yamlWithoutMcp,
              ...(effectiveMcp ? { mcp_profile: effectiveMcp } : {}),
              ...identity,
              source: resolution?.source ?? "yaml",
              stale: resolution?.stale ?? false,
            };
          }),
          ...(mcpConfig.configStatus().mode === "central" ? { mcp_config: mcpConfig.configStatus() } : {}),
          ...(include_raw ? { raw_yaml: raw, yaml_agents: parsed.agents } : {}),
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "list_mcp_registry",
    {
      description:
        "mcp-registry.yaml의 MCP 서버 정본 목록을 조회한다. 민감 URL query/header/env 값은 노출하지 않는다.",
      inputSchema: {},
    },
    async () => {
      try {
        return jsonResult(mcpConfig.listRegistry());
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "list_mcp_profiles",
    {
      description:
        "mcp-profiles.yaml의 agent별/용도별 MCP 노출 프리셋 목록을 조회한다.",
      inputSchema: {},
    },
    async () => {
      try {
        return jsonResult(mcpConfig.listProfiles());
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "list_agents_config_snapshots",
    {
      description:
        "ConfigStore가 만든 agents.yaml snapshot 목록을 최신순으로 조회한다.",
      inputSchema: {},
    },
    async () => {
      try {
        const snapshots = agentConfig.listSnapshots();
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          snapshots: snapshots.map((snapshot) => ({
            snapshot_path: snapshot.snapshotPath,
            snapshot_id: snapshot.snapshotId,
            created_at: snapshot.createdAt,
            mtime: snapshot.mtime,
            size_bytes: snapshot.sizeBytes,
            config_path: snapshot.configPath,
            config_name: snapshot.configName,
            config_hash: snapshot.configHash,
          })),
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "plan_agent_profile_update",
    {
      description:
        "agents.yaml 단일 agent profile 변경 계획(diff)을 생성한다. 넘긴 최상위 필드만 바꾸고 생략한 필드는 보존하며 null은 삭제한다. 중첩 객체는 통째로 교체한다. 파일은 쓰지 않는다.",
      inputSchema: {
        profile: AgentProfilePatchSchema,
        create_if_missing: z.boolean().default(false),
        include_text_diff: z.boolean().optional(),
        includeTextDiff: z.boolean().optional(),
      },
    },
    async ({ profile, create_if_missing, include_text_diff, includeTextDiff }) => {
      try {
        const includeTextDiffValue = include_text_diff ?? includeTextDiff ?? false;
        const plan = await agentConfig.planProfileUpdate(
          profile,
          create_if_missing ?? false,
          { includeTextDiff: includeTextDiffValue },
        );
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          config_checksum: plan.configChecksum,
          base_config_checksum: plan.baseConfigChecksum,
          changed: plan.changed,
          semantic_changes: toAgentConfigSemanticChangeWire(plan.semanticChanges),
          text_diff_included: plan.textDiffIncluded,
          diff: plan.diff,
          snapshot_root: plan.snapshotRoot,
          comment_preservation: plan.commentPreservation,
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "update_agent_profile",
    {
      description:
        "agents.yaml의 단일 agent profile을 변경한다. 넘긴 최상위 필드만 바꾸고 생략한 필드는 보존하며 null은 삭제한다. 중첩 객체는 통째로 교체한다. create_if_missing=true면 새 profile을 추가한다.",
      inputSchema: {
        profile: AgentProfilePatchSchema,
        create_if_missing: z.boolean().default(false),
        include_text_diff: z.boolean().optional(),
        includeTextDiff: z.boolean().optional(),
        expected_config_checksum: z.string().optional(),
        expectedConfigChecksum: z.string().optional(),
      },
    },
    async ({
      profile,
      create_if_missing,
      include_text_diff,
      includeTextDiff,
      expected_config_checksum,
      expectedConfigChecksum,
    }) => {
      try {
        const includeTextDiffValue = include_text_diff ?? includeTextDiff ?? true;
        const central = mcpConfig.configStatus().mode === "central" && profile.mcp_profile !== undefined;
        const { mcp_profile, ...otherProfile } = profile;
        const updated = await agentConfig.replaceProfile(
          central ? otherProfile : profile,
          create_if_missing ?? false,
          {
            includeTextDiff: includeTextDiffValue,
            expectedConfigChecksum:
              expected_config_checksum ?? expectedConfigChecksum,
          },
        );
        if (central) {
          const binding = await setCentralAgentBinding(runtime, profile.id, mcp_profile ?? null);
          if (binding.isError) return binding;
        }
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          config_checksum: updated.configChecksum,
          base_config_checksum: updated.baseConfigChecksum,
          changed: updated.changed,
          semantic_changes: updated.semanticChanges
            ? toAgentConfigSemanticChangeWire(updated.semanticChanges)
            : [],
          text_diff_included: updated.textDiffIncluded ?? includeTextDiffValue,
          diff: updated.diff,
          snapshot_path: updated.snapshotPath,
          applied_at: updated.appliedAt,
          reload_ok: updated.reloadOk ?? true,
          comment_preservation: updated.commentPreservation,
          agent_count: updated.config.agents.length,
          agent: updated.config.agents.find((p) => p.id === profile.id),
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "plan_agent_mcp_profile_update",
    {
      description:
        "에이전트 MCP 연결 변경을 계획한다. 중앙 모드는 중앙 스냅샷, 로컬 모드는 agents.yaml을 기준으로 하며 저장하지 않는다.",
      inputSchema: {
        agent_id: z.string().min(1),
        mcp_profile: z.string().min(1).nullable(),
        include_text_diff: z.boolean().optional(),
        includeTextDiff: z.boolean().optional(),
      },
    },
    async ({ agent_id, mcp_profile, include_text_diff, includeTextDiff }) => {
      try {
        if (mcpConfig.configStatus().mode === "central") {
          const current = mcpConfig.centralAgentMcpProfileId(agent_id) ?? null;
          return jsonResult({ ok: true, mode: "central", agent_id, current, proposed: mcp_profile, changed: current !== mcp_profile });
        }
        const includeTextDiffValue = include_text_diff ?? includeTextDiff ?? false;
        const plan = await agentConfig.planSetAgentMcpProfile(
          agent_id,
          mcp_profile,
          { includeTextDiff: includeTextDiffValue },
        );
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          config_checksum: plan.configChecksum,
          base_config_checksum: plan.baseConfigChecksum,
          changed: plan.changed,
          semantic_changes: toAgentConfigSemanticChangeWire(plan.semanticChanges),
          text_diff_included: plan.textDiffIncluded,
          diff: plan.diff,
          snapshot_root: plan.snapshotRoot,
          comment_preservation: plan.commentPreservation,
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "set_agent_mcp_profile",
    {
      description:
        "에이전트 MCP 연결을 설정하거나 null로 제거한다. 중앙 모드는 중앙 설정에, 로컬 모드는 agents.yaml에 저장한다.",
      inputSchema: {
        agent_id: z.string().min(1),
        mcp_profile: z.string().min(1).nullable(),
        include_text_diff: z.boolean().optional(),
        includeTextDiff: z.boolean().optional(),
        expected_config_checksum: z.string().optional(),
        expectedConfigChecksum: z.string().optional(),
      },
    },
    async ({
      agent_id,
      mcp_profile,
      include_text_diff,
      includeTextDiff,
      expected_config_checksum,
      expectedConfigChecksum,
    }) => {
      try {
        if (mcpConfig.configStatus().mode === "central") return await setCentralAgentBinding(runtime, agent_id, mcp_profile);
        const includeTextDiffValue = include_text_diff ?? includeTextDiff ?? true;
        const updated = await agentConfig.setAgentMcpProfile(
          agent_id,
          mcp_profile,
          {
            includeTextDiff: includeTextDiffValue,
            expectedConfigChecksum:
              expected_config_checksum ?? expectedConfigChecksum,
          },
        );
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          config_checksum: updated.configChecksum,
          base_config_checksum: updated.baseConfigChecksum,
          changed: updated.changed,
          semantic_changes: updated.semanticChanges
            ? toAgentConfigSemanticChangeWire(updated.semanticChanges)
            : [],
          text_diff_included: updated.textDiffIncluded ?? includeTextDiffValue,
          diff: updated.diff,
          snapshot_path: updated.snapshotPath,
          applied_at: updated.appliedAt,
          reload_ok: updated.reloadOk ?? true,
          comment_preservation: updated.commentPreservation,
          agent: updated.config.agents.find((p) => p.id === agent_id),
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "set_agent_atom_contexts",
    {
      description:
        "agents.yaml의 agent.atom_contexts를 교체한다. 각 항목은 atom node_id, bfs depth, titles_only, include_ids, mode를 지정한다.",
      inputSchema: {
        agent_id: z.string().min(1),
        atom_contexts: z.array(AgentAtomContextSchema).default([]),
      },
    },
    async ({ agent_id, atom_contexts }) => {
      try {
        const updated = await agentConfig.setAgentAtomContexts(
          agent_id,
          atom_contexts ?? [],
        );
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          config_checksum: updated.configChecksum,
          base_config_checksum: updated.baseConfigChecksum,
          changed: updated.changed,
          diff: updated.diff,
          text_diff_included: updated.textDiffIncluded ?? true,
          semantic_changes: updated.semanticChanges
            ? toAgentConfigSemanticChangeWire(updated.semanticChanges)
            : [],
          snapshot_path: updated.snapshotPath,
          applied_at: updated.appliedAt,
          reload_ok: updated.reloadOk ?? true,
          comment_preservation: updated.commentPreservation,
          agent: updated.config.agents.find((p) => p.id === agent_id),
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "rollback_agents_config",
    {
      description:
        "ConfigStore가 만든 snapshot으로 agents.yaml을 rollback하고 AgentRegistry를 reload한다.",
      inputSchema: {
        snapshot_path: z.string().min(1),
        include_text_diff: z.boolean().optional(),
        includeTextDiff: z.boolean().optional(),
      },
    },
    async ({ snapshot_path, include_text_diff, includeTextDiff }) => {
      try {
        const includeTextDiffValue = include_text_diff ?? includeTextDiff ?? true;
        const updated = await agentConfig.rollback(snapshot_path, {
          includeTextDiff: includeTextDiffValue,
        });
        return jsonResult({
          ok: true,
          config_path: runtime.agentsConfigPath,
          config_checksum: updated.configChecksum,
          base_config_checksum: updated.baseConfigChecksum,
          changed: updated.changed,
          diff: updated.diff,
          text_diff_included: updated.textDiffIncluded ?? includeTextDiffValue,
          rollback_snapshot_path: updated.snapshotPath,
          snapshot_path: updated.snapshotPath,
          applied_at: updated.appliedAt,
          reload_ok: updated.reloadOk ?? true,
          comment_preservation: updated.commentPreservation,
          agent_count: updated.config.agents.length,
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
