import { registerOrchestratorTools } from "../orchestrator_tools.js";
import { sessionMessageTools, sessionTools, errorResult, errorResultFromError, jsonResult, MESSAGE_RECIPIENT_DENIED } from "@soulstream/mcp-contract";
/**
 * session_mgmt 도구 — Python `mcp_session_mgmt.py` 정합 (키 호환).
 */
import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  REASONING_EFFORT_ACCEPT_SET,
  type ReasoningEffort,
} from "../../engine/protocol.js";

/** Accepts the full read vocabulary; the node validates against the preset. */
const ReasoningEffortToolSchema = z.enum(
  REASONING_EFFORT_ACCEPT_SET as unknown as [ReasoningEffort, ...ReasoningEffort[]],
);

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { AgentProfileUnavailableError, LOCAL_NEW_SESSION_PROFILE_WAIT_MS, type AgentProfileResolution } from "../../agent_profile_source.js";
import { UnknownModelPresetError } from "@soulstream/model-catalog";
import { resolveDelegatedFolderId } from "../../session_folder_fallback.js";
import { resolveStructuralCallerSessionId } from "../../task/delegation_relationship.js";
import { nodeConcurrencyGateFor, type NodeConcurrencyLease } from "../../task/node_concurrency_gate.js";
import { sendMessageToSession } from "../../task/session_message_sender.js";
import type { McpRuntime } from "../runtime.js";
import { resolveMcpCallerAttribution } from "./caller_session.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { requestProfileUse } from "../../control_plane/profile_use_client.js";
import { getCurrentMcpCallerSessionId, getCurrentMcpPrincipal } from "../request_context.js";
import { appendModelPresetLookupHint } from "./model_preset_hint.js";
import {
  describePresetSelection,
  preflightModelPreset,
  preflightModelPresetFallbacks,
  type PresetSelectionEvidence,
} from "./model_preset_preflight.js";

async function requireProfileUse(runtime: McpRuntime, caller: string | undefined, agentId: string) {
  if (!runtime.orch || !caller) return;
  const response = await requestProfileUse(runtime.orch, runtime.nodeId, caller, agentId);
  if (response.ok) return;
  const details: unknown = await response.json().catch(() => null);
  const error = isRecord(details) && isRecord(details.error) ? details.error : null;
  return errorResult(
    typeof error?.message === "string" ? error.message : `Could not check permission for agent profile "${agentId}".`,
    { code: typeof error?.code === "string" ? error.code : undefined },
  );
}

export function registerSessionMgmtTools(
  server: McpServer,
  runtime: McpRuntime,
): void {
  server.registerTool(
    "list_local_agents",
    {
      description: "현재 노드에서 사용 가능한 에이전트 목록.",
      inputSchema: {},
    },
    async () => {
      const profileSource = runtime.agentProfileSource;
      const resolved = profileSource
        ? await profileSource.list()
        : runtime.agentRegistry.list().map((profile) => ({
            profile,
            source: "db" as const,
            stale: false,
          }));
      return jsonResult({
        agents: resolved.map(({ profile: p, source, stale }) => ({
          id: p.id,
          name: p.name,
          backend: p.backend,
          max_turns: p.max_turns ?? null,
          ...(p.default_preset
            ? { default_preset: p.default_preset }
            : {}),
          ...(profileSource ? { source, stale } : {}),
        })),
      });
    },
  );

  server.registerTool(
    "create_agent_session",
    {
      description:
        "현재 노드에 새 에이전트 세션을 생성한다. 비동기 — 세션 ID와 실제로 고른 모델 preset(model_preset), 고른 까닭(model_preset_reason)을 반환. caller_session_id가 있으면 caller_info(v1)를 자동 조립. 결과를 기다리는 위임은 notify_completion=true로 설정한다. 완료 알림을 받을 필요가 없을 때만 false를 사용한다. card_id를 주면 그 카드에 연결된 첨부를 첫 턴에 받는다. card_id를 빼면 부른 세션이 속한 카드를 따른다.",
      inputSchema: {
        agent_id: z.string().optional(),
        model_preset: z.string().min(1).optional(),
        model_preset_fallbacks: z.array(z.string().min(1).refine((item) => item.trim().length > 0)).optional().describe(
          "만들 때와 실행 중 한도에서 차례로 쓸 대체 모델 preset id. 같은 노드 안에서만 쓴다",
        ),
        /** Omit to use the selected model preset's advertised default effort. */
        reasoning_effort: ReasoningEffortToolSchema.optional(),
        prompt: z.string(),
        caller_session_id: z.string().optional(),
        predecessor_session_id: z.string().min(1).optional(),
        notify_completion: z.boolean().optional(),
        folder_id: z.string().optional(),
        card_id: z.string().optional(),
        worktree_id: z.string().uuid().optional(),
      },
    },
    async ({ agent_id, model_preset, model_preset_fallbacks, reasoning_effort, prompt, caller_session_id, predecessor_session_id, notify_completion, folder_id, card_id, worktree_id }) => {
      try {
        await runtime.mcpConfigService?.waitForInitialCentralSync(5_000);
        runtime.mcpConfigService?.assertCentralReady();
      } catch (error) { return errorResultFromError(error); }
      let agentResolution: AgentProfileResolution | undefined;
      let agent: AgentProfile | undefined;
      let resolvedAgentId: string;
      if (runtime.agentProfileSource) {
        try {
          agentResolution = await runtime.agentProfileSource.resolveForNewSession(agent_id, LOCAL_NEW_SESSION_PROFILE_WAIT_MS);
        } catch (error) {
          const result = errorResultFromError(error);
          return error instanceof AgentProfileUnavailableError
            ? { ...result, structuredContent: { ...result.structuredContent, error: { code: error.code, message: error.message, details: error.details } } }
            : result;
        }
        if (agent_id === undefined && !agentResolution) return errorResult("등록된 agent가 없습니다");
        resolvedAgentId = agent_id ?? agentResolution!.profile.id;
        agent = agentResolution?.profile;
      } else {
        const firstAgent = runtime.agentRegistry.list()[0];
        if (!firstAgent) return errorResult("등록된 agent가 없습니다");
        resolvedAgentId = agent_id ?? firstAgent.id;
        agent = runtime.agentRegistry.get(resolvedAgentId);
      }
      if (!agent) {
        return errorResult(`agent_id를 찾을 수 없습니다: ${resolvedAgentId}`);
      }

      const selectedPresetId = model_preset ?? agent.default_preset;
      const fallbackPresetIds = model_preset_fallbacks ?? [];
      let chosenPresetId = selectedPresetId;
      let selection: PresetSelectionEvidence = {};
      const onSelection = (evidence: PresetSelectionEvidence) => { selection = evidence; };
      const isAntigravityPreset = (presetId: string) => runtime.modelCatalog?.snapshot().presets
        .some((preset) => preset.id === presetId && preset.backend === "antigravity") ?? false;
      if (fallbackPresetIds.length > 0) {
        const fallbackPreflight = await preflightModelPresetFallbacks({
          nodeId: runtime.nodeId,
          orch: runtime.orch,
          logger: runtime.logger,
          initialPresetId: selectedPresetId,
          fallbackPresetIds,
          isAntigravityPreset,
          onSelection,
        });
        if (fallbackPreflight.error !== null) return errorResult(fallbackPreflight.error);
        chosenPresetId = fallbackPreflight.chosenPresetId;
      } else {
        const preflightError = await preflightModelPreset({
          nodeId: runtime.nodeId,
          orch: runtime.orch,
          logger: runtime.logger,
          selectedPresetId,
          isAntigravityPreset,
          onSelection,
        });
        if (preflightError !== null) return errorResult(preflightError);
      }
      const useFallbackEffortDefault = chosenPresetId !== selectedPresetId;

      // caller_info 조립 — 명시 caller_session_id 우선, 없으면 MCP request context 사용.
      const attribution = resolveMcpCallerAttribution(runtime, caller_session_id);
      let resolvedFolderId: string | null;
      let inheritedCardId: string | null = null;
      if (caller_session_id?.trim() && attribution.callerSessionId) {
        let caller: Awaited<ReturnType<typeof runtime.db.getSession>> | undefined;
        try {
          caller = await runtime.db.getSession(attribution.callerSessionId);
        } catch (err) {
          runtime.logger.warn({ err, callerSessionId: attribution.callerSessionId }, "caller session folder lookup failed");
        }
        if (caller === null) return errorResult(`SESSION_NOT_FOUND: 호출 세션을 찾을 수 없습니다: ${caller_session_id}. caller_session_id에는 지금 세션의 전체 ID(soulstream_session.agent_session_id)를 넣으세요.`);
        resolvedFolderId = folder_id ?? caller?.folder_id ?? null;
        inheritedCardId = caller?.card_id ?? null;
      } else {
        resolvedFolderId = await resolveDelegatedFolderId(runtime, {
          callerSessionId: attribution.callerSessionId,
          ...(folder_id !== undefined ? { folderId: folder_id } : {}),
        });
        if (card_id === undefined && attribution.callerSessionId) {
          try {
            inheritedCardId = (await runtime.db.getSession(attribution.callerSessionId))?.card_id ?? null;
          } catch (err) {
            runtime.logger.warn({ err, callerSessionId: attribution.callerSessionId }, "caller session card lookup failed");
          }
        }
      }

      const sessionId = randomUUID();
      let lease: NodeConcurrencyLease | undefined;
      try {
        const callerForGate = getCurrentMcpCallerSessionId() ?? attribution.callerSessionId;
        const denied = await requireProfileUse(runtime, callerForGate, agent.id);
        if (denied) return denied;
        lease = nodeConcurrencyGateFor(runtime.taskManager)?.tryAcquire(
          callerForGate ? { excludeSessionId: callerForGate } : undefined,
        );
        if (lease && !lease.allowed) {
          if (lease.reason === "resource_overload") {
            return errorResult(
              `Node resource overloaded: ${lease.resourceSummary} (${lease.active}/${lease.maxConcurrent})`,
              {
                code: "NODE_CONCURRENCY_LIMIT",
                details: {
                  active: lease.active,
                  max_concurrent: lease.maxConcurrent,
                  reason: "resource_overload",
                  resource_summary: lease.resourceSummary,
                },
              },
            );
          }
          return errorResult(
            `Node concurrency limit reached (${lease.active}/${lease.maxConcurrent})`,
            {
              code: "NODE_CONCURRENCY_LIMIT",
              details: { active: lease.active, max_concurrent: lease.maxConcurrent },
            },
          );
        }
        const task = await runtime.taskManager.createTask({
          agentSessionId: sessionId,
          prompt,
          profileId: agent.id,
          ...(agentResolution
            ? {
                agentProfileSnapshot: agent,
                agentProfileHasDbPortrait: agentResolution.portraitSource === "db",
              }
            : {}),
          modelPreset: chosenPresetId,
          ...(!useFallbackEffortDefault && reasoning_effort !== undefined
            ? { reasoningEffort: reasoning_effort }
            : {}),
          ...(fallbackPresetIds.length > 0 && selectedPresetId !== undefined
            ? {
                initialModelPreset: selectedPresetId,
                modelPresetFallbacks: fallbackPresetIds,
              }
            : {}),
          callerSessionId: resolveStructuralCallerSessionId(
            attribution.callerSessionId,
            notify_completion,
          ),
          predecessorSessionId: predecessor_session_id ?? null,
          callerInfo: attribution.callerInfo,
          notifyCompletion: notify_completion,
          folderId: resolvedFolderId,
          cardId: card_id ?? inheritedCardId ?? null,
          ...(worktree_id
            ? {
                worktreeId: worktree_id,
                worktreeActorSessionId: attribution.callerSessionId,
              }
            : {}),
        });
        // fire-and-forget — 도구는 await 하지 않는다.
        runtime.taskExecutor.startNewExecution(task, agent);
        return jsonResult({
          agent_session_id: task.agentSessionId,
          status: task.status,
          model_preset: chosenPresetId ?? null,
          model_preset_reason: describePresetSelection(model_preset, selection),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(
          err instanceof UnknownModelPresetError
            ? appendModelPresetLookupHint(msg, runtime.nodeId)
            : msg,
        );
      } finally {
        if (lease?.allowed) lease.release();
      }
    },
  );

  server.registerTool(
    "send_message_to_session",
    sessionMessageTools.send_message_to_session.config,
    async ({ target_session_id, message, caller_session_id }) => {
      const principal = getCurrentMcpPrincipal();
      const authenticatedSender = principal.sessionId ?? getCurrentMcpCallerSessionId();
      const attribution = resolveMcpCallerAttribution(runtime, authenticatedSender ?? caller_session_id);
      const sender = authenticatedSender ?? attribution.callerSessionId;
      const centralOnly = Boolean(runtime.orch && authenticatedSender);
      const steeringTurnId = authenticatedSender
        ? runtime.taskManager.getTask?.(authenticatedSender)?.activeSteeringTurnId
        : undefined;

      if (runtime.orch && sender && !centralOnly) {
        try {
          const target = await runtime.db.getSession(target_session_id);
          if (target?.agent_id && ["completed", "error", "interrupted"].includes(target.status ?? "")) {
            const denied = await requireProfileUse(runtime, sender, target.agent_id);
            if (denied) return denied;
          }
        } catch (error) {
          return errorResultFromError(error);
        }
      }

      const result = await sendMessageToSession(
        {
          taskManager: runtime.taskManager,
          nodeId: runtime.nodeId,
          ownerLookup: runtime.db,
          logger: runtime.logger,
          orch: runtime.orch,
          outbox: runtime.messageOutbox,
          onResume: runtime.onResume,
        },
        {
          targetSessionId: target_session_id,
          message,
          centralOnly,
          callerInfo: (authenticatedSender || attribution.callerInfo) ? {
            ...attribution.callerInfo,
            ...(authenticatedSender ? { source: "agent" } : {}),
            caller_session_id: sender,
            ...(steeringTurnId ? { steering_turn_id: steeringTurnId } : {}),
            ...(principal.tier === "restricted" && runtime.taskManager.getDeliveryConsumptionRecorder?.()
              ? { restricted_messaging: true } : {}),
          } : undefined,
        },
      );
      if (!result.ok && result.code) return errorResult(result.error ?? MESSAGE_RECIPIENT_DENIED, { code: result.code });
      return jsonResult(result);
    },
  );

  registerOrchestratorTools(server, runtime, [sessionTools.get_session_name, sessionTools.set_session_name]);
}
