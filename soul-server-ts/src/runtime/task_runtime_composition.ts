import { fetchOrchResponse } from "../control_plane/persistence_host_transport.js";
import { readAccountScopes, hostMessages, type HostDecision } from "../security/host_access.js";
import { randomUUID } from "node:crypto";

import type { Logger } from "pino";

import type { AgentRegistry } from "../agent_registry.js";
import type { Env } from "../config.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { ClaudeDeliveryTranscriptReceiptReader } from
  "../engine/claude_delivery_transcript_receipt.js";
import type { ExecutionContextBuilder } from "../context/context_builder.js";
import type { EventPersistence } from "../db/event_persistence.js";
import type { SessionDB } from "../db/session_db.js";
import type { ProviderUsageCommandHandler } from "../auth/provider_usage.js";
import type { SessionMutationHost } from "../control_plane/persistence_host_clients.js";
import { type EngineFactory, type RunnerProcessRuntimeFactory, TaskExecutor, type WorktreeExecutionResolver } from "../task/task_executor.js";
import { chooseSessionModelFallbackTarget } from "../task/session_model_fallback.js";
import {
  TaskCompletionNotifier,
  type CompletionNotifier,
} from "../task/completion_notifier.js";
import { CompletionDeliveryRecoveryWorker } from
  "../task/completion_delivery_recovery_worker.js";
import { ClaudeRuntimeTaskFollowupController } from
  "../task/claude_runtime_task_followup.js";
import type { StartExecutionCallback, TaskManager } from "../task/task_manager.js";
import type { TransientEventLogAggregator } from
  "../task/transient_event_log_aggregator.js";
import type { SessionIsolationComposition } from "./session_isolation_composition.js";
import type { SessionIsolationTurnGate } from "../security/session_isolation_turn.js";
import type { SessionBroadcaster } from "../upstream/session_broadcaster.js";
import { ScheduleDispatcher } from "../schedule/schedule_dispatcher.js";
import type { SoulstreamScheduleService } from "../schedule/schedule_service.js";
import type { OrchProxyConfig } from "../mcp/runtime.js";
import { reportWorkerRefusal } from "../mcp/worker_scope.js";
import { createProducedAttachmentRegistration } from "../attachments/produced_attachment_registration.js";
import { createAttachmentMaterializer } from "../attachments/attachment_materializer.js";
import {
  createAttachmentInputPreparer,
  type PrepareAttachmentInput,
} from "../task/prepare_attachment_input.js";

export interface TaskRuntimeCompositionParams {
  env: Env;
  db: SessionDB;
  logger: Logger;
  agentRegistry: AgentRegistry;
  taskManager: TaskManager;
  engineFactory: EngineFactory;
  modelCatalog: Pick<ModelCatalog, "resolve" | "snapshot">;
  contextBuilder: ExecutionContextBuilder;
  persistence: EventPersistence;
  broadcaster: SessionBroadcaster;
  scheduleService: SoulstreamScheduleService;
  providerUsage?: ProviderUsageCommandHandler;
  orchProxyConfig: OrchProxyConfig;
  prepareAttachmentInput?: PrepareAttachmentInput;
  waitForAttachmentRefs?: (sessionId: string) => Promise<unknown>;
  runnerProcessFactory?: RunnerProcessRuntimeFactory;
  claudeTranscriptReceipt?: Pick<
    ClaudeDeliveryTranscriptReceiptReader,
    "inspectInput" | "inspectNativeTaskNotification"
  >;
  transientEventLogAggregator: TransientEventLogAggregator;
  worktreeResolver?: WorktreeExecutionResolver;
  sessionMutations?: Pick<SessionMutationHost, "setModelSelection">;
  sessionIsolation?: SessionIsolationComposition;
}

export async function readWorkerTurnAccess(
  orchProxyConfig: OrchProxyConfig,
  sessionId: string,
  deliveryIds: readonly string[] | undefined,
): Promise<HostDecision> {
  const query = new URLSearchParams({ turn_session: sessionId });
  for (const id of new Set(deliveryIds)) query.append("delivery_id", id);
  const path = `/api/agent-profiles/runtime?${query}`;
  const fetchDecision = () => fetchOrchResponse(orchProxyConfig, "GET", path, undefined, { timeoutMs: 2000 });
  let response = await fetchDecision().catch(() => undefined);
  if (!response || response.status >= 500) {
    await new Promise(resolve => setTimeout(resolve, 250));
    response = await fetchDecision().catch(() => undefined);
  }
  if (!response?.ok) throw new Error(hostMessages().hostUnavailable);
  const { nonAdminOwner, profileAllowListed, requiredTier, scopedSteering, profiles, deniedDeliveryIds, accountScopeByBackend } = await response.json() as Record<string, unknown>;
  if (deniedDeliveryIds !== undefined && (!Array.isArray(deniedDeliveryIds) ||
      !deniedDeliveryIds.every(id => typeof id === "string" && deliveryIds?.includes(id)))) {
    throw new Error(hostMessages().hostUnavailable);
  }
  const scopes = accountScopeByBackend === undefined ? {} : { accountScopeByBackend: readAccountScopes(accountScopeByBackend) };
  // Older orchestrators return the normal catalog for an unknown query parameter.
  if (nonAdminOwner === undefined && profileAllowListed === undefined && Array.isArray(profiles)) {
    return { ...scopes, nonAdminOwner: true, profileAllowListed: false, requiredTier: "restricted" };
  }
  if (typeof nonAdminOwner !== "boolean" || typeof profileAllowListed !== "boolean") {
    throw new Error(hostMessages().hostUnavailable);
  }
  if (requiredTier !== undefined && requiredTier !== "restricted") {
    throw new Error(hostMessages().hostUnavailable);
  }
  return {
    ...scopes,
    ...(deniedDeliveryIds ? { deniedDeliveryIds } : {}),
    nonAdminOwner,
    profileAllowListed,
    ...(scopedSteering === true ? { scopedSteering: true } : {}),
    requiredTier: nonAdminOwner ? "restricted" : requiredTier,
  };
}

export function createWorkerAttachmentRuntime(
  env: Pick<Env, "INCOMING_FILE_DIR" | "SOULSTREAM_NODE_ID">,
  orchProxyConfig: OrchProxyConfig,
  persistence: Pick<EventPersistence, "waitForSessionAck">,
) {
  const attachmentMaterializer = createAttachmentMaterializer({
    incomingDir: env.INCOMING_FILE_DIR,
    nodeId: env.SOULSTREAM_NODE_ID,
    orch: orchProxyConfig,
    fetch: globalThis.fetch,
  });
  const prepareAttachmentInput = createAttachmentInputPreparer(attachmentMaterializer);
  const producedAttachments = createProducedAttachmentRegistration({
    incomingDir: env.INCOMING_FILE_DIR,
    orch: orchProxyConfig,
    fetch: globalThis.fetch,
  });
  return {
    mcpRuntime: { attachmentMaterializer, producedAttachments },
    taskRuntime: {
      prepareAttachmentInput,
      waitForAttachmentRefs: (sessionId: string) =>
        persistence.waitForSessionAck(sessionId),
    },
  };
}

export interface TaskRuntimeComposition {
  taskExecutor: TaskExecutor;
  completionNotifier: CompletionNotifier;
  completionDeliveryRecoveryWorker?: CompletionDeliveryRecoveryWorker;
  onResume: StartExecutionCallback;
  scheduleDispatcher: ScheduleDispatcher;
  claudeRuntimeTaskFollowup: Pick<
    ClaudeRuntimeTaskFollowupController,
    "collectDetached"
  >;
}

/** Owns task execution, completion delivery, scheduling, and resume wiring. */
export function composeTaskRuntime(
  params: TaskRuntimeCompositionParams,
): TaskRuntimeComposition {
  const {
    env,
    db,
    logger,
    agentRegistry,
    taskManager,
    engineFactory,
    modelCatalog,
    runnerProcessFactory,
    contextBuilder,
    persistence,
    broadcaster,
    scheduleService,
    orchProxyConfig,
    transientEventLogAggregator,
  } = params;
  let taskExecutor: TaskExecutor;
  const onResume: StartExecutionCallback = (task, activation) => {
    if (!task.profileId) {
      throw new Error(`Cannot auto-resume ${task.agentSessionId}: task is missing profileId`);
    }
    const agent = task.agentProfileSnapshot ?? agentRegistry.get(task.profileId);
    if (!agent) {
      throw new Error(
        `Cannot auto-resume ${task.agentSessionId}: unknown agent profile ${task.profileId}`,
      );
    }
    return taskExecutor.startNewExecution(task, agent, activation);
  };

  const completionDeliveryRepository = env.CLAUDE_SESSION_RUNTIME_V2_ENABLED
    ? db.sessionDeliveries()
    : undefined;
  const notificationRecoveryLeaseOwner = env.CLAUDE_SESSION_RUNTIME_V2_ENABLED
    ? `notification:${env.SOULSTREAM_NODE_ID}:${randomUUID()}`
    : undefined;
  const completionNotifier = new TaskCompletionNotifier(
    env.SOULSTREAM_NODE_ID,
    taskManager,
    agentRegistry,
    onResume,
    logger,
    orchProxyConfig,
    undefined,
    db,
    env.CLAUDE_SESSION_RUNTIME_V2_ENABLED,
    completionDeliveryRepository,
    env.CLAUDE_BACKGROUND_RETENTION_CAP_MS,
    async (sessionId, terminalEventId) => {
      const query = new URLSearchParams({
        turn_session: sessionId,
        completion_revision: terminalEventId === undefined ? "" : String(terminalEventId),
      });
      const response = await fetchOrchResponse(orchProxyConfig, "GET", `/api/agent-profiles/runtime?${query}`,
        undefined, { timeoutMs: 2000 });
      if (!response.ok) throw new Error(hostMessages().hostUnavailable);
      const access = await response.json() as { scopedCompletion?: boolean };
      return access.scopedCompletion === true;
    },
  );
  const completionDeliveryRecoveryWorker = env.CLAUDE_SESSION_RUNTIME_V2_ENABLED
    ? new CompletionDeliveryRecoveryWorker({
        recoverPending: () => completionNotifier.recoverPending(),
        recoverNotifications: async () => {
          await taskManager.recoverDeliveryNotifications(
            notificationRecoveryLeaseOwner!,
          );
        },
        logger,
      })
    : undefined;
  const claudeRuntimeTaskFollowup = new ClaudeRuntimeTaskFollowupController({
    taskManager,
    onResume,
    releaseRetainedRunner: async (task) =>
      await taskExecutor.releaseRetainedClaudeRunner(task),
    notifyBackgroundStopped: async (task, firstSentence) => {
      await completionNotifier.notifyBackgroundStopped(task, firstSentence);
    },
    transcriptReceipt: params.claudeTranscriptReceipt,
    logger,
    deliveryV2Enabled: env.CLAUDE_SESSION_RUNTIME_V2_ENABLED,
    sourceNode: env.SOULSTREAM_NODE_ID,
    followupDeadlineMs: env.CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS,
  });

  // off에서는 게이트를 만들지 않는다 — 판정 호출도 정책 파일 읽기도 0회다.
  const sessionIsolation = params.sessionIsolation;
  const sessionIsolationGate: SessionIsolationTurnGate | undefined = sessionIsolation
    ? {
        resolveDecision: async (sessionId, effectiveTurnPreset) =>
          await taskManager.resolveExecutionSecurity(sessionId, effectiveTurnPreset),
        // restricted 판정일 때만 호출된다. full 턴은 정책 파일을 읽지 않는다.
        policyDigest: () => sessionIsolation.runtime.policySource.get().digest,
        // prepare가 기록하는 부착 집합과 같은 수집 함수를 쓴다.
        worktreeAttachmentIds: async (sessionId, taskWorktreeId) =>
          await sessionIsolation.worktreeAttachmentIds(sessionId, taskWorktreeId),
      }
    : undefined;
  taskExecutor = new TaskExecutor({
    async setSteeringTurn(sessionId, registrationId, turnId, deliveryIds) {
      const response = await fetchOrchResponse(orchProxyConfig, "POST", "/api/agent-profiles/runtime/steering-turn",
        { sessionId, registrationId, turnId, deliveryIds }, { timeoutMs: 2000 });
      if (!response.ok) throw new Error(hostMessages().hostUnavailable);
    },
    reportIsolationRefusal(sessionId) {
      reportWorkerRefusal(
        { orch: orchProxyConfig, nodeId: env.SOULSTREAM_NODE_ID, logger },
        sessionId,
        "session_execution",
        "isolation_policy",
      );
    },
    nodeId: env.SOULSTREAM_NODE_ID,
    async turnAccess(sessionId, deliveryIds) {
      await persistence.waitForSessionAck(sessionId);
      const decision = await readWorkerTurnAccess(orchProxyConfig, sessionId, deliveryIds);
      if (decision.scopedSteering && !env.CLAUDE_SESSION_RUNTIME_V2_ENABLED) {
        throw new Error("Steering with sender permissions requires Claude session runtime v2");
      }
      return decision;
    },
    engineFactory,
    db,
    persistence,
    broadcaster,
    logger,
    contextBuilder,
    completionNotifier,
    scheduleToolHandler: scheduleService.makeToolHandler(),
    claudeRuntimeTaskFollowup,
    deliveryConsumptionRecorder: env.CLAUDE_SESSION_RUNTIME_V2_ENABLED
      ? taskManager.getDeliveryConsumptionRecorder()
      : undefined,
    modelCatalog,
    runnerProcessFactory,
    transientEventLogAggregator,
    queuedTerminalResume: async (task) => {
      await taskManager.resumeQueuedAfterTerminal(task, onResume);
    },
    worktreeResolver: params.worktreeResolver,
    sessionMutations: params.sessionMutations,
    persistentDecisionRuntime: params.providerUsage
      ? {
          persistentSessions: taskManager.persistentSessions,
          lookup: { nodeId: env.SOULSTREAM_NODE_ID, orch: orchProxyConfig },
          providerUsage: params.providerUsage,
          scheduleService,
        }
      : undefined,
    waitForAttachmentRefs: params.waitForAttachmentRefs,
    prepareAttachmentInput: params.prepareAttachmentInput,
    claudeAccountPoolEnabled: env.CLAUDE_ACCOUNT_POOL_ENABLED,
    sessionIsolation: sessionIsolationGate,
    profileWorkspaceResolver: {
      // A recovered task's execution agent is the worktree, so the profile
      // workspace must come from the registry rather than that agent.
      resolveProfileWorkspace: (profileId: string) =>
        agentRegistry.get(profileId)?.workspace_dir,
    },
    sessionModelFallbackRuntime: {
      chooseTarget: (task) =>
        chooseSessionModelFallbackTarget(task, {
          nodeId: env.SOULSTREAM_NODE_ID,
          orch: orchProxyConfig,
          modelCatalog,
          logger,
        }),
      persistentSessions: taskManager.persistentSessions,
      scheduleService,
    },
    backgroundRetentionCapMs: env.CLAUDE_BACKGROUND_RETENTION_CAP_MS,
  });
  completionDeliveryRecoveryWorker?.start();
  const scheduleDispatcher = new ScheduleDispatcher(
    { nodeId: env.SOULSTREAM_NODE_ID },
    scheduleService,
    taskManager,
    onResume,
    logger,
    completionNotifier,
  );
  scheduleDispatcher.start();

  return {
    taskExecutor,
    completionNotifier,
    completionDeliveryRecoveryWorker,
    onResume,
    scheduleDispatcher,
    claudeRuntimeTaskFollowup,
  };
}
