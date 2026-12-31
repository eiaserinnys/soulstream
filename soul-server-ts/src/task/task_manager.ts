/** Coordinates task lifecycle metadata; TaskExecutor owns engine execution. */

import type { Logger } from "pino";

import type { AgentRegistry } from "../agent_registry.js";
import type { ModelCatalog } from "../model_catalog.js";
import { canonicalPresetId, UnknownModelPresetError } from "@soulstream/model-catalog";
import type { FolderHostClient } from "../folder/folder_host_client.js";
import type { ExecutionContextBuilder } from "../context/context_builder.js";
import type { PersistentResumeObserver } from "../context/persistent_jev_observer.js";
import type { AcknowledgeReviewOutcome, SessionDB } from "../db/session_db.js";
import type { EventPersistence } from "../db/event_persistence.js";
import type { ClaudeSessionRuntimeControl } from "../engine/claude_session_client_registry.js";
import {
  createMissingSessionMutationHost,
  type SessionMutationHost,
} from "../control_plane/persistence_host_clients.js";

import { isTerminalTaskStatus, type Task } from "./task_models.js";
import { AutoResumeTransition } from "./task_auto_resume_transition.js";
import type { LlmContinuation } from "./task_llm_continuation.js";
import { createEvictedTaskLoader } from "./task_evicted_hydration.js";
import { isUserStopConverged, TaskLifecycleTransition, type TerminationCleanupPorts } from "./task_lifecycle_transition.js";
import { TaskRunnerRecovery } from "./task_runner_recovery.js";
import {
  TaskLifecycleRoute,
  type FinalizeTaskParams,
  type StopOptions,
} from "./task_lifecycle_route.js";
import { ToolApprovalRecovery } from "./task_tool_approval_recovery.js";
import { RunningInterventionTransition } from "./task_running_intervention_transition.js";
import { TaskCreation, type CreateTaskParams } from "./task_creation.js";
import type { TaskCreationHook } from "./task_creation_hook.js";
import {
  TaskDeliveryRoute,
  type DeliverInputResponseParams,
  type DeliverInputResponseResult,
  type DeliverToolApprovalParams,
  type DeliverToolApprovalResult,
} from "./task_delivery_route.js";
import {
  TaskInterventionRoute,
  type AddInterventionParams,
  type AddInterventionResult,
  type StartExecutionCallback,
  type TaskInterventionRouteDeps,
} from "./task_intervention_route.js";
import { ResponseEventPublisher } from "./task_response_event_publisher.js";
import { TaskDeliveryLedgerGate } from "./task_delivery_ledger_gate.js";
import {
  settleQueuedOfForgottenTask,
  type ForgottenQueueLedger,
} from "./forgotten_task_queue_settlement.js";
import { SessionNotificationPublisher } from "./task_session_notification.js";
import { SessionDeliveryNotificationRecovery } from "./session_delivery_notification_recovery.js";
import { PersistentSessionControl } from "./persistent_session_control.js";
import type { SessionBroadcaster } from "../upstream/session_broadcaster.js";
import {
  type ClaudeRuntimeBackgroundTasksResult,
  type ClaudeRuntimeTaskListResult,
  type ClaudeRuntimeTaskOutputResult,
  type ClaudeRuntimeTaskStopResult,
} from "./claude_runtime_control.js";
import { TaskClaudeRuntimeControlRoute } from "./task_claude_runtime_control_route.js";
import { assertTrustedExecutionPresets, resolveModelPresetSelection } from "./task_model_preset.js";
import {
  IsolationPolicyUnavailableError,
  resolveExecutionSecurityDecision,
} from "../security/session_execution_policy.js";
import type { ExecutionSecurityDecision } from "../security/session_isolation_contract.js";
import type { PrepareAttachmentInput } from "./prepare_attachment_input.js";
import {
  resolveEffortPreset,
  resolveReasoningEffortForCreate,
} from "./task_reasoning_effort.js";

export type { CreateTaskParams } from "./task_creation.js";
export type {
  DeliverInputResponseParams,
  DeliverInputResponseResult,
  DeliverInputResponseStatus,
  DeliverToolApprovalParams,
  DeliverToolApprovalResult,
  DeliverToolApprovalStatus,
} from "./task_delivery_route.js";
export type {
  AddInterventionParams,
  AddInterventionResult,
  StartExecutionCallback,
} from "./task_intervention_route.js";
export type { FinalizeTaskParams } from "./task_lifecycle_route.js";

const TASK_CREATION_DELETE_DRAIN_TIMEOUT_MS = 5_000;

export class TaskManager {
  private readonly tasks = new Map<string, Task>();
  private readonly taskLoads = new Map<string, Promise<Task | null>>();
  private readonly taskCreation: TaskCreation;
  private readonly toolApprovalRecovery: ToolApprovalRecovery;
  private readonly responseEventPublisher: ResponseEventPublisher;
  private readonly deliveryRoute: TaskDeliveryRoute;
  private readonly interventionRoute: TaskInterventionRoute;
  private readonly lifecycleRoute: TaskLifecycleRoute;
  private readonly deliveryLedgerGate: TaskDeliveryLedgerGate;
  /** 배달 장부가 켜져 있을 때만 있다. 잊힌 task의 큐 정리에 쓴다. */
  private readonly deliveryRepository: ForgottenQueueLedger | undefined;
  private readonly deliveryNotificationRecovery?: SessionDeliveryNotificationRecovery;
  private readonly sessionNotificationPublisher: SessionNotificationPublisher;
  private readonly claudeRuntimeControlRoute: TaskClaudeRuntimeControlRoute;
  private readonly loadEvictedTask: (sessionId: string) => Promise<Task | null>;
  /** Reads the stored session as a fresh task without touching the memory map. */
  private readonly readStoredTask: (sessionId: string) => Promise<Task | null>;
  readonly persistentSessions: PersistentSessionControl;
  private readonly sessionMutations: SessionMutationHost;
  private readonly runnerRecovery: TaskRunnerRecovery;
  private readonly autoResumeTransition: AutoResumeTransition;
  private readonly lifecycleTransition: TaskLifecycleTransition;

  constructor(
    private readonly nodeId: string,
    private readonly db: SessionDB,
    private readonly broadcaster: SessionBroadcaster,
    private readonly logger: Logger,
    persistence?: EventPersistence,
    contextBuilder?: ExecutionContextBuilder,
    private readonly agentRegistry?: AgentRegistry,
    folderHost?: Pick<FolderHostClient, "assignSessionToFolder">,
    taskCreationHook?: TaskCreationHook,
    private readonly deliveryRuntimeV2Enabled = false,
    sessionRuntimeControl?: ClaudeSessionRuntimeControl,
    private readonly modelCatalog?: Pick<ModelCatalog, "resolve" | "snapshot">,
    sessionMutations?: SessionMutationHost,
    observePersistentResume?: PersistentResumeObserver,
    prepareAttachmentInput?: PrepareAttachmentInput,
    resolveNotificationScope?: TaskInterventionRouteDeps["resolveNotificationScope"],
    private readonly queuedDeliveryRecoveryComplete?: () => boolean,
  ) {
    this.sessionMutations = sessionMutations ?? createMissingSessionMutationHost();
    const loadEvictedTask = createEvictedTaskLoader({ db, logger, nodeId, agentRegistry });
    this.readStoredTask = loadEvictedTask;
    this.loadEvictedTask = (sessionId) => {
      const activeLoad = this.taskLoads.get(sessionId);
      if (activeLoad) return activeLoad;

      const load = loadEvictedTask(sessionId).then((loaded) => {
        const remembered = this.tasks.get(sessionId);
        if (remembered) return remembered;
        if (loaded) this.tasks.set(sessionId, loaded);
        return loaded;
      }).finally(() => {
        if (this.taskLoads.get(sessionId) === load) this.taskLoads.delete(sessionId);
      });
      this.taskLoads.set(sessionId, load);
      return load;
    };
    this.persistentSessions = new PersistentSessionControl({
      nodeId,
      getTask: (sessionId) => this.tasks.get(sessionId),
      loadEvictedTask: (sessionId) => this.loadEvictedTask(sessionId),
      readStoredTask: (sessionId) => this.readStoredTask(sessionId),
      rememberTask: (task) => {
        this.tasks.set(task.agentSessionId, task);
      },
      persistence,
      logger,
      modelCatalog: this.modelCatalog,
      resolveCurrentBackend: (task) => {
        if (task.modelPresetBackend) return task.modelPresetBackend;
        if (task.modelPreset) {
          if (!this.modelCatalog) {
            throw new Error(`Model catalog is not configured; cannot resolve preset: ${task.modelPreset}`);
          }
          try {
            return this.modelCatalog.resolve(task.modelPreset).backend;
          } catch (error) {
            if (!(error instanceof UnknownModelPresetError)) throw error;
          }
        }
        if (task.recordedModelBackend) return task.recordedModelBackend;
        const profile = task.agentProfileSnapshot
          ?? (task.profileId ? this.agentRegistry?.get(task.profileId) : undefined);
        return profile?.backend;
      },
    });
    const gatedSessionRuntimeControl = deliveryRuntimeV2Enabled
      ? sessionRuntimeControl
      : undefined;
    this.taskCreation = new TaskCreation({
      nodeId: this.nodeId,
      db,
      sessionMutations: this.sessionMutations,
      persistence,
      folderHost,
      broadcaster,
      logger,
      taskCreationHook,
      hasTask: (sessionId) => this.tasks.has(sessionId),
      rememberTask: (task) => {
        this.tasks.set(task.agentSessionId, task);
      },
    });
    const lifecycleTransition = new TaskLifecycleTransition({
      logger,
      persistence,
      // 종료가 거절되면 중앙 세션 없음을 확인하고 로컬 소유를 정리한다(카드 #1266).
      readCentralSession: (sessionId) => db.getSession(sessionId),
      forgetTask: (task) => this.forgetTaskObject(task),
    });
    this.lifecycleTransition = lifecycleTransition;
    this.lifecycleRoute = new TaskLifecycleRoute({
      getTask: (sessionId) => this.tasks.get(sessionId),
      listTasks: () => Array.from(this.tasks.values()),
      forgetTask: (sessionId) => {
        this.tasks.delete(sessionId);
      },
      lifecycleTransition,
      sessionMutations: this.sessionMutations,
      broadcaster,
      logger,
      closeSessionRuntime: gatedSessionRuntimeControl
        ? (sessionId, reason) => gatedSessionRuntimeControl.close(sessionId, reason)
        : undefined,
      hasSessionRuntime: gatedSessionRuntimeControl
        ? (sessionId) => gatedSessionRuntimeControl.has(sessionId)
        : undefined,
    });
    const runningInterventionTransition = new RunningInterventionTransition({
      ...(contextBuilder ? { assignedCardContext: (task: Task, inputId?: string | null) => contextBuilder.buildAssignedCardContext(task, inputId) } : {}),
      broadcaster,
      logger,
      persistence,
      ...(prepareAttachmentInput ? { prepareAttachmentInput } : {}),
    });
    this.autoResumeTransition = new AutoResumeTransition({
      logger,
      persistence,
      observePersistentResume,
      contextBuilder,
      agentRegistry,
      settleRejection: (task, verdict) => lifecycleTransition.settleRejection(task, verdict, null),
    });
    this.runnerRecovery = new TaskRunnerRecovery({
      getTask: (sessionId) => this.tasks.get(sessionId),
      loadTask: (sessionId) => this.loadEvictedTask(sessionId),
      rememberTask: (task) => this.tasks.set(task.agentSessionId, task),
      lifecycleTransition,
      logger,
      ...(persistence ? { persistence } : {}),
    });
    const deliveryRepository = deliveryRuntimeV2Enabled
      ? db.sessionDeliveries()
      : undefined;
    this.deliveryRepository = deliveryRepository;
    this.deliveryLedgerGate = new TaskDeliveryLedgerGate(
      deliveryRuntimeV2Enabled,
      deliveryRepository,
      deliveryRuntimeV2Enabled ? db.claudeBackgroundTasks() : undefined,
      deliveryRuntimeV2Enabled ? nodeId : undefined,
      logger,
    );
    this.sessionNotificationPublisher = new SessionNotificationPublisher({
      broadcaster,
      logger,
      persistence,
    });
    this.deliveryNotificationRecovery =
      deliveryRuntimeV2Enabled && deliveryRepository
        ? new SessionDeliveryNotificationRecovery({
            repository: deliveryRepository.notifications,
            publish: (task, message, disposition) =>
              this.sessionNotificationPublisher.publish(task, message, disposition),
            resolveTask: (sessionId) => this.resolveNotificationTask(sessionId),
            targetNodeId: nodeId,
            logger,
          })
        : undefined;
    this.responseEventPublisher = new ResponseEventPublisher({
      broadcaster,
      logger,
      persistence,
    });
    this.toolApprovalRecovery = new ToolApprovalRecovery({
      getTask: (sessionId) => this.tasks.get(sessionId),
      loadEvictedTask: (sessionId) => this.loadEvictedTask(sessionId),
      rememberTask: (task) => {
        this.tasks.set(task.agentSessionId, task);
      },
      persistToolApprovalResolved: (task, params) =>
        this.responseEventPublisher.publishToolApprovalResolved(task, params),
      emitSessionUpdated: (task) => this.broadcaster.emitSessionUpdated(task),
      logger,
    });
    this.deliveryRoute = new TaskDeliveryRoute({
      getTask: (sessionId) => this.tasks.get(sessionId),
      toolApprovalRecovery: this.toolApprovalRecovery,
      responseEventPublisher: this.responseEventPublisher,
      agentRegistry,
      sessionRuntimeControl: gatedSessionRuntimeControl,
    });
    this.claudeRuntimeControlRoute = new TaskClaudeRuntimeControlRoute({
      db,
      getTask: (sessionId) => this.tasks.get(sessionId),
      sessionRuntimeControl: gatedSessionRuntimeControl,
    });
    this.interventionRoute = new TaskInterventionRoute({
      getTask: (sessionId) => this.tasks.get(sessionId),
      loadEvictedTask: (sessionId) => this.loadEvictedTask(sessionId),
      rememberTask: (task) => {
        this.tasks.set(task.agentSessionId, task);
      },
      runningInterventionTransition,
      autoResumeTransition: this.autoResumeTransition,
      deliveryLedgerGate: deliveryRuntimeV2Enabled ? this.deliveryLedgerGate : undefined,
      resolveNotificationScope,
      sessionNotificationPublisher: deliveryRuntimeV2Enabled
        ? this.sessionNotificationPublisher
        : undefined,
      projectClosedRunner: async (task, detail) =>
        await this.runnerRecovery.projectClosed(task, detail),
      readSessionTermination: (sessionId) => this.db.getSession(sessionId),
      resumeQueuedAfterStop: (task, onResume) => this.resumeQueuedAfterTerminal(task, onResume),
      logger: this.logger,
    });
  }

  setCompletionNotifier(
    completionNotifier: Parameters<TaskLifecycleTransition["setCompletionNotifier"]>[0],
  ): void {
    this.lifecycleTransition.setCompletionNotifier(completionNotifier);
  }

  /** 종료 거절의 정리 포트를 나중에 잇는다. 러너 복구가 등록 은퇴를 잇는다. */
  setTerminationCleanupPorts(ports: TerminationCleanupPorts): void {
    this.lifecycleTransition.setCleanupPorts(ports);
  }

  /**
   * 새 Task 생성 + host 등록 + 추적 가능한 orch projection 예약. 신규 task creation policy는
   * TaskCreation이 소유하고, TaskManager는 public collection API를 유지한다.
   */
  async createTask(params: CreateTaskParams): Promise<Task> {
    const resolvedParams = params;
    const agent = resolvedParams.profileId
      ? this.agentRegistry?.get(resolvedParams.profileId)
      : undefined;
    const canonicalParams = this.withNumberedPresets(
      agent && resolvedParams.profileId !== agent.id
        ? { ...resolvedParams, profileId: agent.id }
        : resolvedParams,
    );
    // Reasoning effort is decided exactly once, here, so every creation entry
    // point (REST, cross-node WS, local MCP, remote MCP) shares one validator.
    // Callers must not pre-resolve or pre-validate it.
    const selectedPreset = agent && !resolvedParams.modelPresetBackend
      ? resolveModelPresetSelection(canonicalParams, agent, this.modelCatalog)
      : undefined;
    const effortPreset = selectedPreset
      ?? resolveEffortPreset(canonicalParams.modelPreset, this.modelCatalog);
    assertTrustedExecutionPresets({
      agent: canonicalParams.agentProfileSnapshot ?? agent,
      presetId: selectedPreset?.id ?? (canonicalParams.modelPreset?.trim() || null),
      fallbackPresetIds: canonicalParams.modelPresetFallbacks ?? [],
      platform: process.platform,
      modelCatalog: this.modelCatalog,
    });
    const reasoningEffort = resolveReasoningEffortForCreate(
      effortPreset,
      canonicalParams.reasoningEffort,
      (canonicalParams.agentProfileSnapshot ?? agent)?.reasoning_effort,
    );
    const paramsWithEffort: CreateTaskParams = {
      ...canonicalParams,
      reasoningEffort,
    };

    if (!agent || resolvedParams.modelPresetBackend || !selectedPreset) {
      return await this.taskCreation.createTask(paramsWithEffort);
    }
    return await this.taskCreation.createTask({
      ...paramsWithEffort,
      model: selectedPreset.model,
      modelPreset: selectedPreset.id,
      modelPresetBackend: selectedPreset.backend,
      modelPresetEnv: selectedPreset.env,
    });
  }

  /**
   * 패밀리 이름으로 들어온 프리셋을 넘버링 id로 바꾼다. 세션 행과 대체 정책에는
   * 가리키는 판이 바뀌어도 흔들리지 않는 실제 프리셋 id만 남는다.
   */
  private withNumberedPresets(params: CreateTaskParams): CreateTaskParams {
    const catalog = this.modelCatalog;
    if (!catalog) return params;
    const aliases = catalog.snapshot().preset_aliases;
    const numbered = (id: string) => canonicalPresetId(aliases, id.trim());
    return {
      ...params,
      ...(params.modelPreset ? { modelPreset: numbered(params.modelPreset) } : {}),
      ...(params.initialModelPreset ? { initialModelPreset: numbered(params.initialModelPreset) } : {}),
      ...(params.modelPresetFallbacks ? { modelPresetFallbacks: params.modelPresetFallbacks.map(numbered) } : {}),
    };
  }

  getTask(sessionId: string): Task | undefined {
    return this.tasks.get(sessionId);
  }

  /**
   * 이번 턴의 실행 보안 판정. LLM 프록시 세션임을 확인한 뒤에는 caller 계보를
   * 읽지 않고 `null`을 돌려준다(호출자는 이 메서드 자체를 부르지 않는다).
   * 판정에 필요한 읽기가 실패하면 턴을 진행하지 않고
   * `ISOLATION_POLICY_UNAVAILABLE`로 거절한다.
   */
  async resolveExecutionSecurity(
    sessionId: string,
    effectiveTurnPreset: string | null | undefined,
  ): Promise<ExecutionSecurityDecision | null> {
    let task = this.tasks.get(sessionId);
    if (!task) {
      try {
        task = await this.loadEvictedTask(sessionId) ?? undefined;
      } catch (error) {
        throw new IsolationPolicyUnavailableError(sessionId, error);
      }
    }
    if (!task) {
      throw new IsolationPolicyUnavailableError(
        sessionId,
        new Error("session task is not loaded"),
      );
    }
    if (task.sessionType === "llm") return null;

    return await resolveExecutionSecurityDecision(sessionId, effectiveTurnPreset, {
      platform: process.platform,
      readSession: (id) => this.db.getSessionCallerChain(id),
      readNodePreset: (agentId) => {
        if (agentId === null) return null;
        return this.agentRegistry?.get(agentId)?.default_preset ?? null;
      },
      isTrustedPreset: (presetId) => {
        if (!this.modelCatalog) return false;
        try {
          return this.modelCatalog.resolve(presetId).trusted_execution === true;
        } catch (error) {
          if (error instanceof UnknownModelPresetError) return false;
          throw error;
        }
      },
    });
  }

  /**
   * 예약 발화가 실패로 닫히기 전에 생략했던 부모 완료 전달을 등록할 때 쓴다.
   * getTask는 메모리 Map만 보므로, 재시작으로 밀려난 task는 addIntervention과
   * 같은 지연 로드 길로 불러온다.
   */
  async resolveScheduleResumeTask(sessionId: string): Promise<Task | null> {
    const task = await this.resolveNotificationTask(sessionId);
    return task;
  }

  async hydrateRunnerRecoveryTask(sessionId: string): Promise<Task | null> {
    const task = await this.runnerRecovery.hydrate(sessionId);
    return task;
  }

  async listExistingSessionIds(sessionIds: string[]): Promise<string[]> {
    return await this.db.listExistingSessionIds(sessionIds);
  }

  /** 거둔 러너의 메모리 task를 내린다. 다음 조회는 저장소에서 다시 읽는다. */
  forgetRunnerRecoveryTask(task: Task): void {
    this.forgetTaskObject(task);
  }

  /**
   * 맵의 지금 값이 넘겨받은 그 task 객체일 때만 지운다. 낡은 task 객체로 같은 세션의 새
   * task를 지우지 않는다. 지울 때 메모리 큐에 남은 지시는 노드 재시작을 기다리지 않고
   * 장부에서 정리한다(설계 약속 13: 받은 지시는 적용, 반환, 모름 가운데 하나로 끝난다).
   */
  private forgetTaskObject(task: Task): void {
    const current = this.tasks.get(task.agentSessionId);
    if (current !== task) {
      this.logger.info(
        { sessionId: task.agentSessionId, mapHasTask: current !== undefined },
        "task forget skipped: the memory map no longer holds this task object",
      );
      return;
    }
    this.tasks.delete(task.agentSessionId);
    const queued = task.interventionQueue.splice(0);
    if (queued.length === 0 || !this.deliveryRepository) return;
    void settleQueuedOfForgottenTask(this.deliveryRepository, queued).catch((error: unknown) => {
      this.logger.warn(
        { err: error, sessionId: task.agentSessionId, queued: queued.length },
        "queued instructions of a forgotten task could not be settled in the ledger; node-start recovery still owns them",
      );
    });
  }

  async markRunnerFailure(
    task: Task,
    message: string,
  ): Promise<void> {
    await this.runnerRecovery.markFailure(task, message);
  }

  async resumeQueuedAfterTerminal(
    task: Task,
    onResume: StartExecutionCallback,
  ): Promise<boolean> {
    return await this.autoResumeTransition.resumeQueuedAfterTerminal(task, onResume);
  }

  async projectClosedRunner(task: Task, detail: string): Promise<boolean> {
    return await this.runnerRecovery.projectClosed(task, detail);
  }

  getDeliveryConsumptionRecorder(): Pick<
    TaskDeliveryLedgerGate,
    "recordConsumed" | "recordTurnStarted" | "recordRunnerHandoff"
      | "recordPendingSuperseded" | "discardIfConsumed"
      | "recordConsumptionFailure" | "recordAdmissionFailure"
      | "deferWebhookBeforeTurn"
      | "recordRuntimeFollowupRelationConsumed"
  > | undefined {
    return this.deliveryRuntimeV2Enabled ? this.deliveryLedgerGate : undefined;
  }

  listTasks(): Task[] {
    return Array.from(this.tasks.values());
  }

  async recoverDeliveryNotifications(
    attemptToken: string,
    limit = 100,
  ): Promise<number> {
    return await this.deliveryNotificationRecovery?.recover(attemptToken, limit) ?? 0;
  }

  async listClaudeRuntimeTasks(sessionId: string): Promise<ClaudeRuntimeTaskListResult> {
    return await this.claudeRuntimeControlRoute.list(sessionId);
  }

  async getClaudeRuntimeTaskOutput(
    sessionId: string,
    taskId: string,
  ): Promise<ClaudeRuntimeTaskOutputResult> {
    return await this.claudeRuntimeControlRoute.output(sessionId, taskId);
  }

  async stopClaudeRuntimeTask(
    sessionId: string,
    taskId: string,
  ): Promise<ClaudeRuntimeTaskStopResult> {
    return await this.claudeRuntimeControlRoute.stopClaudeRuntimeTask(
      sessionId,
      taskId,
    );
  }

  async backgroundClaudeRuntimeTasks(
    sessionId: string,
    toolUseId?: string,
  ): Promise<ClaudeRuntimeBackgroundTasksResult> {
    return await this.claudeRuntimeControlRoute.backgroundClaudeRuntimeTasks(
      sessionId,
      toolUseId,
    );
  }

  /**
   * AskUserQuestion/input_request 응답 전달.
   *
   * Delivery route policy는 TaskDeliveryRoute가 소유한다. TaskManager는 기존 public
   * API 표면을 유지하는 wrapper다.
   */
  async deliverInputResponse(
    params: DeliverInputResponseParams,
  ): Promise<DeliverInputResponseResult> {
    return await this.deliveryRoute.deliverInputResponse(params);
  }

  /**
   * Agents SDK tool approval 전달.
   *
   * AskUserQuestion/respond와 별도 capability로 분리한다. `respond`는 Claude
   * input_request에만 대응하고, `approve_tool`/`reject_tool`은 Agents SDK
   * RunToolApprovalItem interruption에만 대응한다. Delivery route policy는
   * TaskDeliveryRoute가 소유한다.
   */
  async deliverToolApproval(
    params: DeliverToolApprovalParams,
    onResume?: StartExecutionCallback,
  ): Promise<DeliverToolApprovalResult> {
    return await this.deliveryRoute.deliverToolApproval(params, onResume);
  }

  /**
   * 진행 중 turn abort. Runtime v2에서는 terminal Task의 남은 session runtime도 회수.
   * 성공 시 status=interrupted로 전환. 없으면 false.
   *
   * TaskLifecycleTransition.cancelTask가 runner interrupt를 await한 다음
   * 사용자 중단 상태와 terminal persistence를 확정한다. interrupt 결과에 따라
   * interrupted 또는 stop_failed로 기록되며, TaskExecutorFinalizer가 terminal event를 반영한다.
   */
  async cancelTask(
    sessionId: string,
    reason?: string,
    options: StopOptions = {},
  ): Promise<boolean> {
    if (!options.discardQueued) {
      return this.lifecycleRoute.cancelTask(sessionId, reason, options);
    }
    if (this.queuedDeliveryRecoveryComplete?.() === false) return false;
    const task = this.tasks.get(sessionId) ?? await this.loadEvictedTask(sessionId);
    if (!task) return this.lifecycleRoute.cancelTask(sessionId, reason, options);
    if (task.discardingQueue) return false;
    task.discardingQueue = true;
    try {
      if (task.executionActivation) await task.executionActivation.promise.catch(() => undefined);
      if (task.interruptBarrierKind === "intervention_handoff") {
        await task.interruptRequest?.catch(() => false);
      }
      if (task.runnerReleaseClaim) await task.runnerReleaseClaim.completion;
      await task.stoppedExecutionDrain?.catch(() => undefined);
      const execution = task.executionPromise;
      if (isTerminalTaskStatus(task.status)) await execution?.catch(() => undefined);
      if (!await this.lifecycleRoute.cancelTask(sessionId, reason, options)) return false;
      // A stopped preparation may put its message back as it unwinds.
      await execution?.catch(() => undefined);
      await task.stoppedExecutionDrain?.catch(() => undefined);
      for (const message of [...task.interventionQueue]) {
        if (message.deliveryId) {
          const row = await this.deliveryRepository?.markUncertain(
            message.deliveryId, message.deliveryAttemptToken, "session_queue_discarded",
          ) ?? await this.deliveryRepository?.get(message.deliveryId);
          if (row?.aggregate_state !== "dead_letter" && row?.aggregate_state !== "consumed") return false;
        }
        const index = task.interventionQueue.indexOf(message);
        if (index >= 0) task.interventionQueue.splice(index, 1);
      }
      return isUserStopConverged(task) && !task.executionActivation && !task.interventionQueue.length;
    } catch (err) {
      this.logger.warn({ err, sessionId }, "Failed to stop and discard queued messages");
      return false;
    } finally {
      task.discardingQueue = undefined;
    }
  }

  /**
   * Task 제거. 메모리 + DB + broadcast.
   * 진행 중이면 cancel 후 promise drain 대기.
   */
  async deleteTask(sessionId: string, audit?: import("../control_plane/persistence_host_clients.js").SessionDeleteAuditContext): Promise<boolean> {
    if (!this.tasks.has(sessionId)) {
      const task = await this.loadEvictedTask(sessionId);
      if (!task) return false;
      this.tasks.set(sessionId, task);
    }
    const creationEffectsDrained = await this.taskCreation.waitForDeferredEffects(
      sessionId,
      TASK_CREATION_DELETE_DRAIN_TIMEOUT_MS,
    );
    if (!creationEffectsDrained) {
      this.logger.warn(
        {
          sessionId,
          timeoutMs: TASK_CREATION_DELETE_DRAIN_TIMEOUT_MS,
        },
        "task creation projections did not drain before delete deadline",
      );
      // Projection ports are not abortable. Refuse this attempt instead of
      // deleting underneath a live page/folder mutation that could recreate
      // references after the session row is gone; the caller can safely retry.
      throw new Error(
        `task creation projections did not drain before delete deadline: ${sessionId}`,
      );
    }
    return await this.lifecycleRoute.deleteTask(sessionId, ...(audit ? [audit] as const : []));
  }

  /**
   * 모든 진행 중 task 정지 + drain. shutdown 시 호출.
   * 종료 신호 직후 DB 상태를 terminal로 먼저 기록한다. 프로세스 재시작이 drain보다
   * 먼저 완료되어도 대시보드에 stale running 세션이 남지 않아야 한다.
   */
  async shutdown(): Promise<void> {
    await this.lifecycleRoute.shutdown();
    const drained = await this.taskCreation.drainDeferredEffects();
    if (!drained) {
      this.logger.warn(
        "task creation projections did not drain before the shutdown deadline; durable replay remains pending",
      );
    }
  }

  /**
   * 외부 실행기(LLM proxy 등)가 만든 task를 완료/실패 상태로 마무리한다.
   *
   * TaskExecutorFinalizer는 engine lifecycle까지 닫는 전용 경로라 LLM proxy에서 재사용할 수 없다.
   * 이 메서드는 세션 상태·완료 시각·LLM usage를 terminal event effect로 원자 반영한다.
   */
  async finalizeTask(params: FinalizeTaskParams): Promise<Task | undefined> {
    return await this.lifecycleRoute.finalizeTask(params);
  }

  async acknowledgeReview(sessionId: string): Promise<AcknowledgeReviewOutcome> {
    let task: Task | null | undefined = this.tasks.get(sessionId);
    if (!task) {
      try {
        task = await this.loadEvictedTask(sessionId);
      } catch (err) {
        this.logger.warn({ err, sessionId }, "runtime review state unavailable before acknowledge");
      }
    }
    const outcome = await this.sessionMutations.acknowledgeReview(
      sessionId,
      `acknowledge_review:${sessionId}:${task?.lastEventId ?? 0}`,
    );
    if (outcome !== "acknowledged" && outcome !== "already_acknowledged") {
      return outcome;
    }

    if (!task) {
      this.logger.warn(
        { sessionId, outcome },
        "runtime review repair missing task after durable acknowledge",
      );
      return outcome;
    }
    task.reviewState = "acknowledged";
    try {
      await this.broadcaster.emitSessionUpdated(task);
    } catch (err) {
      this.logger.warn({ err, sessionId }, "session_updated review acknowledge broadcast failed");
    }
    return outcome;
  }

  /**
   * 진행 중인 대화의 1급 진입점 (B-4, 분석 캐시
   * `20260517-1410-codex-ts-folder-resume-intervene.md` §D-3).
   *
 * Python `service/task_manager.py:563-642 add_intervention` 정본의 codex 적응판.
 *
 * 세션 상태 분기:
 *   - Running: `EnginePort.intervene()`가 백엔드별 전달 방식을 감춘다.
 *     현재 전달하면 `{delivered: true}`, 지금 전달할 수 없으면 사유와 다음 소비 시점을
 *     포함한 queue/defer 결과를 반환한다.
   *   - Completed/Error/Interrupted: user_message를 박고 status를 "running"으로 돌린 뒤
   *     queue push + session_updated + onResume 콜백 호출 → `{autoResumed}`. 콜백은 호출자가
   *     새 실행을 시작하도록 제공. design-principles §1(지식 경계) —
   *     task_manager는 executor를 import하지 않는다.
   *   - 미존재 task: `Error` throw — 호출자(dispatcher)가 sendError로 변환.
   *
   * 단일 process·단일 task Map이라 mutex 불요. broadcast 실패는 격리 (task 진행은 유지).
   */
  async addIntervention(
    params: AddInterventionParams,
    onResume: StartExecutionCallback,
  ): Promise<AddInterventionResult> {
    await this.resolveNotificationTask(params.agentSessionId);
    return await this.interventionRoute.addIntervention(params, onResume);
  }

  async ensureRunning(params: AddInterventionParams, onResume: StartExecutionCallback) {
    await this.resolveNotificationTask(params.agentSessionId);
    return this.interventionRoute.ensureRunning(params, onResume);
  }

  /** 끝난 llm 세션에 글을 보내면 claude 엔진 대신 이 이어 쓰기가 같은 세션을 재개한다. */
  attachLlmContinuation(continuation: LlmContinuation): void {
    this.autoResumeTransition.attachLlmContinuation(continuation);
  }

  private async resolveNotificationTask(sessionId: string): Promise<Task | null> {
    const active = this.tasks.get(sessionId);
    if (active) return await this.reloadRestingPersistentTaskIfMoved(active);
    const loaded = await this.loadEvictedTask(sessionId);
    if (!loaded) return null;
    this.tasks.set(sessionId, loaded);
    return loaded;
  }

  /**
   * A resting PAS can be handed to another node (its saved run node, or a fallback model) and
   * later handed back here. The central handoff records a pending generation that targets this
   * node, but the memory task cached before the session left still holds the old terminal record,
   * model and generation, so resuming it would be refused. When the store holds a handoff to this
   * node that memory has not seen, drop the memory task and continue from the stored one. A failed
   * read keeps the memory task, as before.
   */
  private async reloadRestingPersistentTaskIfMoved(task: Task): Promise<Task> {
    if (!isIdleRestingPersistentTask(task)) return task;
    let stored: Task | null;
    try {
      stored = await this.readStoredTask(task.agentSessionId);
    } catch (error) {
      this.logger.warn(
        { err: error, sessionId: task.agentSessionId },
        "resting persistent task could not be compared with the store; resuming the memory task",
      );
      return task;
    }
    const handoff = stored?.persistentGeneration?.pending;
    if (
      !stored
      || handoff?.targetNodeId !== this.nodeId
      || handoff.requestedAt === task.persistentGeneration?.pending?.requestedAt
    ) {
      return task;
    }
    // The read awaited: another caller may have started or replaced this task meanwhile.
    const current = this.tasks.get(task.agentSessionId);
    if (current !== task || !isIdleRestingPersistentTask(task)) return current ?? task;
    this.logger.info(
      {
        sessionId: task.agentSessionId,
        memoryTerminalEventId: task.terminalEventId ?? null,
        storedTerminalEventId: stored.terminalEventId ?? null,
        handoffRequestedAt: handoff.requestedAt,
      },
      "resting persistent task was handed back to this node; continuing from the store",
    );
    this.forgetTaskObject(task);
    this.tasks.set(task.agentSessionId, stored);
    return stored;
  }

}

function isIdleRestingPersistentTask(task: Task): boolean {
  return task.persistent === true
    && isTerminalTaskStatus(task.status)
    && task.executionPromise === undefined
    && task.executionActivation === undefined
    && task.runnerRetainedForDetachedWork !== true
    && task.runnerReleaseClaim === undefined
    && task.interventionQueue.length === 0;
}
