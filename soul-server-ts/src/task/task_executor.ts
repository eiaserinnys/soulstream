import { VERIFIED_SANDBOX_BACKENDS } from "@soulstream/wire-schema/sandbox-backends";
import { allowsAccount } from "@soulstream/wire-schema/account-scope";
import { usageProviderForExecution, isClaudeAccountPoolTarget } from "./usage_provider.js";
import { explicitTools, hostMessages, readAccountScopes, TurnAccessUnavailableError, type HostDecision } from "../security/host_access.js";
/**
 * TaskExecutor — Task 실행 흐름 (Phase B-3).
 * 500줄 예외: turn state machine의 단일 제어 경로를 보존한다. 이벤트 발행·종료 등
 * 독립 행위는 전용 모듈로 이미 추출되어 있다.
 *
 * 책임:
 *   1. EnginePort 인스턴스를 engineFactory(agent)로 생성
 *   2. task.runner 설정 (engine capability와 command dispatcher를 원자적으로 구성)
 *   3. engine.execute() AsyncIterable drain
 *   4. 매 yield 이벤트: 저장 대상은 persistEvent → emitEventEnvelope → handleSideEffects,
 *      wire-schema의 transient 분류는 영속화 없이 emitEventEnvelope → handleSideEffects
 *   5. session event 첫 yield: task.codexThreadId 박기
 *   6. 종료 시: terminal event + terminal_transition effect를 ACK barrier까지 반영
 *
 * Codex 단일턴 — _consumeEventStream이 generator 완료까지 drain하면 task 종료.
 * 멀티턴/idle 전환은 B-4.
 */

import type { Logger } from "pino";
import { randomUUID } from "node:crypto";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { ModelCatalog } from "../model_catalog.js";
import type { ProviderUsageCommandHandler } from "../auth/provider_usage.js";
import type {
  BackendId,
  EnginePort,
  ReasoningEffort,
  ScheduleToolUseHandler,
  SSEEventPayload,
  SupportsCompact,
} from "../engine/protocol.js";
import { makeContextUsagePayload } from "../engine/context_usage.js";
import { captureGenerationBootstrap, persistGenerationBootstrap, persistGenerationGrowth } from "./persistent_generation_bootstrap.js";
import type { EventPersistence } from "../db/event_persistence.js";
import type { SessionDB } from "../db/session_db.js";
import type { SessionMutationHost } from "../control_plane/persistence_host_clients.js";
import type { SessionBroadcaster } from "../upstream/session_broadcaster.js";
import {
  readStoredPersistentSettings,
  type PersistentModelSelection,
} from "@soulstream/wire-schema/persistent-session-settings";
import type { ExecutionContextBuilder } from "../context/context_builder.js";
import {
  createInProcessTaskRunnerRuntime,
  createTaskRunnerRuntime,
  type TaskRunnerRuntime,
} from "../runner/task_runner_runtime.js";
import { isUnpersistedPreBootstrapEvent } from "../runner/engine_event_stream.js";
import type { RunnerRegistration } from "../runner/runner_process_registry.js";
import { RunnerOrphanedSpawnError } from "../runner/runner_process_dispatcher.js";
import type { RunnerPhaseObservation } from "../runner/runner_phase_observation.js";
import {
  ISOLATION_AUTH_UNAVAILABLE,
  ISOLATION_POLICY_UNAVAILABLE,
  ISOLATION_SHARED_DEPENDENCY_INODE,
  IsolationAuthUnavailableError,
  IsolationPreparationPolicyError,
  IsolationSharedDependencyInodeError,
  SESSION_ISOLATION_UNAVAILABLE,
  SessionIsolationUnavailableError,
  isolationPreparationFailureDetail,
} from "../runner/session_filesystem_errors.js";
import {
  executionPolicyDigest,
  isEffectivePermissionIsolation,
  type ExecutionSecurityDecision,
} from "../security/session_isolation_contract.js";
import {
  desiredRunnerIsolation,
  fullRunnerIsolation,
  runnerIsolationAllowsReuse,
  type RunnerIsolationIdentity,
  type SessionIsolationTurnGate,
} from "../security/session_isolation_turn.js";

import { ExecutionAdmissionInFlightError } from "./execution_admission_errors.js";
import type { CompletionNotifier } from "./completion_notifier.js";
import { TaskExecutorFinalizer } from "./task_executor_finalizer.js";
import { TaskEngineFailureRecovery } from "./task_engine_failure_recovery.js";
import { TaskEngineEventPublisher } from "./task_engine_event_publisher.js";
import { ANTIGRAVITY_MISSING_REASON, prepareAntigravityResume, queueAntigravityRollover } from "./antigravity_default_conversation.js";
import type { TransientEventLogAggregator } from "./transient_event_log_aggregator.js";
import { TaskEngineTurnRunner } from "./task_engine_turn_runner.js";
import { TaskInitialMessagePublisher } from "./task_initial_message_publisher.js";
import { applyCanonicalSessionProjection } from
  "./task_canonical_session_projection.js";
import { classifyRunnerAdoptRejection } from "./state/node_adopt_rejection.js";
import {
  adoptionTargetsSameExecution,
  type AdoptionAttempt,
} from "./state/adoption_attempt.js";
import {
  TaskLifecycleTransition,
  type TerminationCleanupPorts,
} from "./task_lifecycle_transition.js";
import { releaseTaskRunner } from "./task_runner_release.js";
import {
  beginTurnStartSignal,
  endTurnStartSignal,
  isTurnStartEvent,
  resolveTurnStartSignal,
} from "./task_turn_start_signal.js";
import {
  NodeAdoptionRejectedError,
  NodeResponseRejectedError,
  adoptResponseOfVerdict,
  judgeNodeResponse,
  mayMarkCentralError,
  nodeResponseFactsFromApplication,
  nodeResponseFactsFromError,
  nodeResponseRejection,
  type NodeAdoptionApplication,
  type NodeResponseContext,
  type NodeResponseVerdict,
} from "./state/node_response_handling.js";
import {
  type RunnerAdoptionApplication,
} from "./runner_adoption_rejected_error.js";
import {
  createExecutionActivation,
  isActiveTaskStatus,
  isTerminalTaskStatus,
  type ExecutionActivation,
  type InterventionMessage,
  type ObservedClaudeContextUsage,
  type Task,
  type TaskStatus,
} from "./task_models.js";
import { buildClaudeContextUsageMetadataEntry, buildModelBackendMetadataEntry } from "./task_metadata.js";
import {
  dequeueNextTurnInterventions,
  dequeueInterventionsInLane,
  prependCarriedDeliveries,
  requeueAfterHandoffAttempt,
  isRuntimeFollowup,
  matchesIntervention,
  rejoinUnstartedInterventions,
  removeInterventionMessage,
  sortInterventionsByPriority,
} from "./task_intervention_queue.js";
import {
  resolveTurnLoopTransition,
  type TurnLoopTransitionDecision,
} from "./task_turn_loop_transition.js";
import {
  TaskTurnInputBuilder,
  TurnInputPreparationError,
  type TaskTurnInput,
} from "./task_turn_input_builder.js";
import { failBlockingClaudeRuntimeWork } from "./claude_runtime_state.js";
import {
  CLAUDE_RUNTIME_TASK_FOLLOWUP_SOURCE,
  type ClaudeRuntimeTaskFollowupPort,
} from "./claude_runtime_task_followup.js";
import type { TaskDeliveryLedgerGate } from "./task_delivery_ledger_gate.js";
import type { PersistentSessionControl } from "./persistent_session_control.js";
import {
  SESSION_MODEL_FALLBACK_RESUME_PROMPT,
  type SessionModelFallbackTarget,
} from "./session_model_fallback.js";
import { SESSION_MODEL_FALLBACK_REASON } from "@soulstream/wire-schema/model-preset-fallbacks";
import type { SoulstreamScheduleService } from "../schedule/schedule_service.js";
import { TaskDeliveryConsumption } from "./task_delivery_consumption.js";
import { TaskDeliveryTurnReceipt } from "./task_delivery_turn_receipt.js";
import {
  decidePersistentGeneration,
  type DecisionTrigger,
} from "./persistent_decision.js";
import { isCacheKeepaliveInput } from "./persistent_keepalive_marker.js";
import {
  isTurnResponseEvent,
  SILENT_TURN_MESSAGE,
  wouldCompleteWithoutResponse,
} from "./task_silent_turn_guard.js";
import {
  buildPersistentDecisionInput,
  completeEventEndedAt,
} from "./persistent_decision_input.js";
import type { ClaudeBackgroundConsumptionProof } from
  "./claude_background_result_consumption.js";
import {
  applyModelPresetRuntime,
  effectiveTaskBackend,
} from "./task_model_preset.js";
import {
  beginGenerationRolloverIfPending,
  reconcileGenerationBeforeExecution,
  commitStart as commitGenerationStart,
  complete as completeGenerationRollover,
  persistUnavailablePresetFailure,
  publishStarted as publishGenerationStarted,
} from "./persistent_generation_rollover.js";
import {
  executionIsSuccessorTurn,
  isCompleteRunnerExecutionIdentity,
  type RunnerTerminalFact,
} from "./execution_registration.js";
import {
  CLAUDE_BACKEND_ROLLOVER_LIMIT,
  claudeBackendRolloverMetadataEntry,
  createClaudeContextRecoveryObservation,
  estimateClaudeTurnInputTokens,
  fatalPromptTooLongEvent,
  observeClaudeContextRecoveryEvent,
  shouldPreemptivelyCompact,
  type ClaudeBackendRolloverReason,
} from "./claude_context_recovery.js";
import { CLAUDE_RESUME_TRANSCRIPT_MISSING_ERROR_CODE } from
  "../engine/claude_resume_transcript.js";
import type { PrepareAttachmentInput } from "./prepare_attachment_input.js";

const CLAUDE_RUNTIME_PENDING_AFTER_TURN_MESSAGE = "Claude runtime session remained active after the engine turn ended; marking this turn failed so follow-up messages can resume.";

/**
 * AgentProfile → EnginePort 생성. backend별 분기는 factory 구현체 담당.
 * 세 번째 인자는 in-process full 세션의 자격 증명(ssf1) 대상 세션 ID다.
 */
export type EngineFactory = (
  agent: AgentProfile,
  backendOverride?: BackendId,
  agentSessionId?: string,
) => EnginePort;

export interface RunnerProcessRuntimeFactory {
  (
    task: Task,
    agent: AgentProfile,
    backend: BackendId,
  ): TaskRunnerRuntime;
  /**
   * 이 팩토리가 restricted 실행을 실제로 준비할 수 있는지. 미설정/false면
   * restricted 턴은 full로 내려가지 않고 `SESSION_ISOLATION_UNAVAILABLE`로
   * 실패한다(fail-closed). full 턴에는 영향이 없다.
   */
  isolationSupported?: boolean;
  antigravityWorkspace?(sessionId: string): { conversationId?: string; instructionsPresent: boolean };
  recover?(
    task: Task,
    registration: RunnerRegistration,
    mode?: "adopt" | "replay" | "offline",
    phaseObservation?: RunnerPhaseObservation,
  ): TaskRunnerRuntime;
}

interface RecoveredRunnerTerminalObservation {
  fact: RunnerTerminalFact;
  detail: string | null;
}

/**
 * 잇기 거절로 소비를 멈춘 프레임 통로다.
 *
 * 다시 될 수 있는 거절은 러너를 붙인 채 둔다. 프레임 통로는 프레임마다
 * 확인(ack)을 받아야 아이가 다음 프레임으로 넘어가므로, 소비를 영영 멈추면
 * 나중에 잇기가 적용돼도 그 턴의 출력이 서버로 오지 않는다. 붙인 러너에
 * 잇기 전이만 다시 보내는 길이 적용을 받으면 이 통로를 이어서 소비한다.
 */
interface SuspendedRecoveredExecution {
  agent: AgentProfile;
  runner: TaskRunnerRuntime;
  frames: AsyncIterable<import("../runner/frame_protocol.js").RunnerEventFrame>;
  terminalObservation?: RecoveredRunnerTerminalObservation;
}

function recoveredRunnerTerminalObservation(
  task: Task,
  registration: RunnerRegistration,
): RecoveredRunnerTerminalObservation | undefined {
  const lifecycle = registration.lifecycle;
  if (!lifecycle || lifecycle.execution_state === "running") return undefined;
  if (executionIsSuccessorTurn(task, lifecycle.execution_command_id)) {
    return {
      fact: "failed",
      detail:
        "이전 실행의 러너 종료 기록이라 이번 실행의 종료를 알 수 없습니다. "
        + `러너 lifecycle의 실행 명령은 ${lifecycle.execution_command_id ?? "없음"}, `
        + `이번 실행의 등록은 ${task.executionRegistration?.executionCommandId ?? "없음"}입니다.`,
    };
  }
  return {
    fact: lifecycle.execution_state,
    detail: lifecycle.terminal_error?.message ?? null,
  };
}

/**
 * 격리 판정 포트가 던진 오류를 턴 실패 경로가 그대로 기록하는 형태로 바꾼다.
 * 실패 경로는 `error.message`만 저장하므로 코드를 메시지 앞에 붙여 남긴다.
 */
function isolateGateFailure(error: unknown): Error {
  const message = isolationPreparationFailureDetail(error) ?? (error instanceof Error ? error.message : String(error));
  switch ((error as { code?: unknown } | null)?.code) {
    case ISOLATION_AUTH_UNAVAILABLE:
      return new IsolationAuthUnavailableError(message, error);
    case ISOLATION_POLICY_UNAVAILABLE:
      return new IsolationPreparationPolicyError(
        message,
        error,
      );
    case ISOLATION_SHARED_DEPENDENCY_INODE:
      return new IsolationSharedDependencyInodeError(
        message,
        error,
      );
    case SESSION_ISOLATION_UNAVAILABLE:
      return new SessionIsolationUnavailableError(
        message,
        error,
      );
    default:
      return error instanceof Error ? error : new Error(message);
  }
}

export interface WorktreeExecutionResolver {
  resolveExecutionWorkspace(worktreeId: string): Promise<string>;
}

/**
 * Reads the profile's original workspace from the agent registry.
 *
 * A resumed task's agent snapshot may already carry the attached worktree path
 * as its `workspace_dir`, so it cannot answer this. The isolation plan's host
 * root must be the profile workspace even when the execution cwd is a worktree.
 */
export interface ProfileWorkspaceResolver {
  resolveProfileWorkspace(profileId: string): string | undefined;
}

/**
 * 일반 세션의 실행 중 한도 전환 포트. 미주입이면 이 기능은 동작하지 않는다
 * (legacy 호출자와 테스트 환경 호환).
 */
export interface SessionModelFallbackRuntime {
  chooseTarget(task: Task): Promise<SessionModelFallbackTarget | null>;
  persistentSessions: Pick<
    PersistentSessionControl,
    "requestSessionModelFallbackRollover" | "cancelPendingGenerationRollover"
  >;
  scheduleService: Pick<SoulstreamScheduleService, "scheduleResumeAfterLimit">;
}

interface PersistentDecisionRuntime {
  lookup?: import("../mcp/tools/model_preset_preflight.js").ModelPresetLookup;
  persistentSessions: Pick<PersistentSessionControl, "requestGenerationRollover">;
  providerUsage: ProviderUsageCommandHandler;
  scheduleService: Pick<
    SoulstreamScheduleService,
    "deleteCacheKeepaliveSchedules" | "scheduleCacheKeepalive" | "scheduleResumeAfterLimit"
  >;
}

const TURN_ACCESS_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

export interface TaskExecutorOptions {
  nodeId?: string;
  turnAccess?: (sessionId: string, deliveryIds?: readonly string[]) => Promise<import("../security/host_access.js").HostDecision>;
  setSteeringTurn?: (sessionId: string, registrationId: string, turnId: string, deliveryIds: string[] | null) => Promise<void>;
  reportIsolationRefusal?: (sessionId: string) => void;
  engineFactory: EngineFactory;
  db: SessionDB;
  persistence: EventPersistence;
  broadcaster: SessionBroadcaster;
  logger: Logger;
  contextBuilder: ExecutionContextBuilder;
  completionNotifier: CompletionNotifier;
  scheduleToolHandler?: ScheduleToolUseHandler;
  claudeRuntimeTaskFollowup?: ClaudeRuntimeTaskFollowupPort;
  deliveryConsumptionRecorder?: Pick<
    TaskDeliveryLedgerGate,
    | "recordConsumed"
    | "recordTurnStarted"
    | "recordRunnerHandoff"
    | "discardIfConsumed"
    | "recordConsumptionFailure"
    | "recordAdmissionFailure"
    | "recordRuntimeFollowupRelationConsumed"
  > & Partial<Pick<TaskDeliveryLedgerGate, "deferWebhookBeforeTurn">>;
  modelCatalog?: Pick<ModelCatalog, "resolve" | "snapshot">;
  runnerProcessFactory?: RunnerProcessRuntimeFactory;
  transientEventLogAggregator?: TransientEventLogAggregator;
  queuedTerminalResume?: (task: Task) => void | Promise<void>;
  worktreeResolver?: WorktreeExecutionResolver;
  sessionMutations?: Pick<SessionMutationHost, "setModelSelection">;
  persistentDecisionRuntime?: PersistentDecisionRuntime;
  waitForAttachmentRefs?: (sessionId: string) => Promise<unknown>;
  prepareAttachmentInput?: PrepareAttachmentInput;
  claudeAccountPoolEnabled?: boolean;
  /**
   * 약한 모델 세션 격리 판정 포트. `SESSION_ISOLATION_MODE=off`면 undefined로
   * 주입되어 판정 호출이 0회다. enforce일 때만 CLI 세션 턴마다 정확히 한 번
   * `resolveDecision`을 부른다.
   */
  sessionIsolation?: SessionIsolationTurnGate;
  sandboxReady?: () => boolean;
  profileWorkspaceResolver?: ProfileWorkspaceResolver;
  /** 일반 세션 실행 중 한도 전환. 미주입이면 동작하지 않는다. */
  sessionModelFallbackRuntime?: SessionModelFallbackRuntime;
  /** 클로드 백그라운드 보유 상한. 넘기면 보유를 풀고 부른 세션에 알린다. */
  backgroundRetentionCapMs?: number;
}

/** 거절된 전이가 이 러너가 아닌 낡은 등록의 것이면 그 표시를 잇기 응답에 싣는다. */
function staleRegistrationMark(verdict: NodeResponseVerdict): { staleRegistration?: true } {
  return verdict.facts.registration === "different" ? { staleRegistration: true } : {};
}

export class TaskExecutor {
  private readonly generationReplay = new WeakMap<Task, { reason: string; inputs: readonly InterventionMessage[] }>();
  /** 턴 출력을 읽는 중인 task가 엔진 치명 오류로 그 읽기를 오류로 끝내는 길. */
  private readonly fatalEngineErrorFailers = new WeakMap<
    Task,
    { fail(error: Error): void; readonly waiters: number }
  >();
  /**
   * 턴 출력 읽기가 끝난 task와 그때 서 있던 실행 슬롯. 그 뒤 같은 실행이 끝맺기 전에 온 치명 오류를
   * 쥐어 두는 판단에 쓴다. 실행이 끝나면(슬롯이 풀리면) 지운다.
   */
  private readonly fatalReadEnded = new WeakMap<Task, Promise<void>>();
  /**
   * 읽기가 끝난 뒤 실행이 끝맺기 전에 온 치명 오류와 그것이 온 실행 슬롯. 그 실행이 끝나거나 같은
   * 실행의 다음 읽기가 서면 이어진다. 다른 실행에는 쓰지 않는다.
   */
  private readonly lateFatalEngineErrors = new WeakMap<
    Task,
    { message: string; execution: Promise<void> }
  >();
  /** 시동 장벽을 이 클래스가 직접 세운 것(넘겨받은 장벽과 구분한다). */
  private readonly ownedStartBarriers = new WeakSet<ExecutionActivation>();
  private readonly engineEventPublisher: TaskEngineEventPublisher;
  private readonly engineFailureRecovery: TaskEngineFailureRecovery;
  private readonly lifecycleTransition: TaskLifecycleTransition;
  private readonly executorFinalizer: TaskExecutorFinalizer;
  private readonly initialMessagePublisher: TaskInitialMessagePublisher;
  private readonly engineTurnRunner: TaskEngineTurnRunner;
  private readonly turnInputBuilder: TaskTurnInputBuilder;
  private readonly deliveryConsumption?: TaskDeliveryConsumption;
  // Each entry identifies the failed execution that scheduled the next restart.
  private readonly localWebhookRefusals = new WeakMap<Task, {
    count: number;
    messages: InterventionMessage[];
  }>();
  private readonly turnAccessFailures = new WeakMap<Task, { count: number }>();
  private readonly queuedTerminalResume: TaskExecutorOptions["queuedTerminalResume"];
  private readonly suspendedRecoveredExecutions =
    new WeakMap<Task, SuspendedRecoveredExecution>();
  constructor(private readonly options: TaskExecutorOptions) {
    const { db, persistence, broadcaster, logger, completionNotifier } = options;
    this.queuedTerminalResume = options.queuedTerminalResume;
    this.lifecycleTransition = new TaskLifecycleTransition({
      logger,
      persistence,
      completionNotifier,
      readCentralSession: (sessionId) => db.getSession(sessionId),
    });
    this.executorFinalizer = new TaskExecutorFinalizer({
      lifecycleTransition: this.lifecycleTransition,
      logger,
      notifyBackgroundStopped: async (task, firstSentence) => {
        await this.lifecycleTransition.notifyBackgroundStopped(task, firstSentence);
      },
      ...(options.backgroundRetentionCapMs !== undefined
        ? { retentionCapMs: options.backgroundRetentionCapMs }
        : {}),
    });
    this.engineEventPublisher = new TaskEngineEventPublisher({
      broadcaster,
      logger,
      persistence,
      ...(options.transientEventLogAggregator
        ? { transientEventLogAggregator: options.transientEventLogAggregator }
        : {}),
    });
    this.engineFailureRecovery = new TaskEngineFailureRecovery({
      logger,
      reportIsolationRefusal: options.reportIsolationRefusal,
    });
    this.initialMessagePublisher = new TaskInitialMessagePublisher({
      broadcaster,
      logger,
      persistence,
    });
    this.turnInputBuilder = new TaskTurnInputBuilder({
      contextBuilder: options.contextBuilder,
      initialMessagePublisher: this.initialMessagePublisher,
      logger,
      prepareAttachmentInput: options.prepareAttachmentInput,
      waitForAttachmentRefs: options.waitForAttachmentRefs,
    });
    this.engineTurnRunner = new TaskEngineTurnRunner({
      scheduleToolHandler: options.scheduleToolHandler,
      modelCatalog: options.modelCatalog,
      claudeAccountPoolEnabled: options.claudeAccountPoolEnabled ?? false,
    });
    this.deliveryConsumption = options.deliveryConsumptionRecorder
      ? new TaskDeliveryConsumption(options.deliveryConsumptionRecorder, logger)
      : undefined;
  }

  /**
   * Task 실행 시작. fire-and-forget — 호출자가 *await하지 않는다*.
   *
   * task.executionPromise에 drain promise를 박아 *후속 shutdown/cancel*이 drain 가능.
   * promise 실패는 task.error에 박히고 status="error"로 전환.
   */
  startNewExecution(
    task: Task,
    agent: AgentProfile,
    activation?: ExecutionActivation,
  ): Promise<void> {
    // Any actual execution start (explicit retry or a new delivery) reopens the
    // drain that a preparation failure closed.
    if (!activation?.queuedTerminalResume) {
      this.turnAccessFailures.delete(task);
      this.localWebhookRefusals.delete(task);
    }
    task.queuedTerminalResumeBlocked = undefined;
    const turnStartSignal = beginTurnStartSignal(task);
    let started: Promise<void>;
    try {
      const releaseClaim = task.runnerReleaseClaim;
      started = releaseClaim
        ? this.startExecutionAfterRunnerReleaseClaim(
          task,
          agent,
          activation,
          releaseClaim,
        )
        : this.startExecutionWithRegistrationRecord(task, agent, activation);
    } catch (error) {
      if (turnStartSignal) endTurnStartSignal(task, turnStartSignal);
      throw error;
    }
    if (turnStartSignal) {
      const settle = (): void => endTurnStartSignal(task, turnStartSignal);
      void started.then(settle, settle);
    }
    return started;
  }

  private async startExecutionAfterRunnerReleaseClaim(
    task: Task,
    agent: AgentProfile,
    activation: ExecutionActivation | undefined,
    firstClaim: NonNullable<Task["runnerReleaseClaim"]>,
  ): Promise<void> {
    let claim: Task["runnerReleaseClaim"] = firstClaim;
    while (claim) {
      await claim.completion;
      claim = task.runnerReleaseClaim;
    }
    return await this.startExecutionWithRegistrationRecord(task, agent, activation);
  }

  /**
   * 실행을 시작하는 모든 길(새 위임, 도구 승인 재개, 직접 시작)이 슬롯을 잡기 전에 거치는 곳이다.
   * 시동 장벽(executionActivation)을 워크트리 확인 같은 비동기 준비보다 먼저 세운다. 장벽이 이미
   * 서 있거나(재개 길이 넘긴 것 포함) 실행 등록을 쓰지 않는 노드면 세우지 않고, 겹친 시작은 아래
   * 기존 검사가 거절한다. 시작이 던지거나 거절로 끝나면 세운 장벽을 거둔다.
   */
  private startExecutionWithRegistrationRecord(
    task: Task,
    agent: AgentProfile,
    transferredActivation?: ExecutionActivation,
  ): Promise<void> {
    const barrier = transferredActivation === undefined
      && task.executionActivation === undefined
      && this.supportsExecutionRegistration()
      ? createExecutionActivation()
      : undefined;
    if (barrier) this.ownedStartBarriers.add(barrier);
    if (!barrier) {
      return this.startExecutionBehindBarrier(task, agent, transferredActivation);
    }
    holdActivation(task, barrier);
    const dropBarrier = (error: unknown): void => {
      releaseActivationSlot(task, barrier);
      void Promise.resolve(barrier.reject(error)).catch(() => undefined);
    };
    try {
      const started = this.startExecutionBehindBarrier(task, agent, barrier);
      void started.catch(dropBarrier);
      return started;
    } catch (error) {
      dropBarrier(error);
      throw error;
    }
  }

  private startExecutionBehindBarrier(
    task: Task,
    agent: AgentProfile,
    transferredActivation?: ExecutionActivation,
  ): Promise<void> {
    if (!task.worktreeId) {
      task.resolvedWorkspaceDir = undefined;
      task.profileWorkspaceDir = undefined;
      return this.startExecutionWithResolvedRegistrationRecord(
        task,
        agent,
        transferredActivation,
      );
    }
    if (!this.options.worktreeResolver) {
      throw new Error(`WORKTREE_UNAVAILABLE: resolver missing for ${task.worktreeId}`);
    }
    if (
      task.executionPromise
      || (task.executionActivation && task.executionActivation !== transferredActivation)
    ) {
      throw new ExecutionAdmissionInFlightError(task.agentSessionId);
    }
    const profileWorkspaceDir = this.resolveProfileWorkspaceDir(agent);
    if (!profileWorkspaceDir) {
      const unavailable = new ProfileWorkspaceUnavailableError(
        `${agent.id} (${task.agentSessionId})`,
      );
      holdActivation(task, transferredActivation);
      return this.holdExecutionSlot(
        task,
        this.handleExecutionFailure(task, transferredActivation, unavailable),
      );
    }
    const promise = this.resolveWorktreeAndStartExecution(
      task,
      agent,
      task.worktreeId,
      this.options.worktreeResolver,
      transferredActivation,
      profileWorkspaceDir,
    );
    return this.holdExecutionSlot(task, promise);
  }

  private resolveProfileWorkspaceDir(agent: AgentProfile): string | undefined {
    if (!this.options.profileWorkspaceResolver) return agent.workspace_dir;
    return this.options.profileWorkspaceResolver.resolveProfileWorkspace(agent.id);
  }

  private async resolveWorktreeAndStartExecution(
    task: Task,
    agent: AgentProfile,
    worktreeId: string,
    worktreeResolver: WorktreeExecutionResolver,
    transferredActivation: ExecutionActivation | undefined,
    profileWorkspaceDir: string,
  ): Promise<void> {
    let workspaceDir: string;
    try {
      workspaceDir = await worktreeResolver.resolveExecutionWorkspace(worktreeId);
    } catch (error) {
      task.resolvedWorkspaceDir = undefined;
      const unavailable = new Error(
        `WORKTREE_UNAVAILABLE: ${worktreeId}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
      holdActivation(task, transferredActivation);
      await this.handleExecutionFailure(task, transferredActivation, unavailable);
      return;
    }
    task.resolvedWorkspaceDir = workspaceDir;
    // 아래에서 agent를 워크트리 경로로 치환하기 전의 프로필 경로를 남긴다.
    // 격리 계획의 hostWorkspaceRoot는 이 값을 쓴다. 복원 경로의 agent는
    // 이미 워크트리 경로이므로 여기서 agent.workspace_dir을 쓰면 안 된다.
    task.profileWorkspaceDir = profileWorkspaceDir;
    return await this.startExecutionWithResolvedRegistrationRecord(
      task,
      { ...agent, workspace_dir: workspaceDir },
      transferredActivation,
      true,
    );
  }

  private startExecutionWithResolvedRegistrationRecord(
    task: Task,
    agent: AgentProfile,
    transferredActivation?: ExecutionActivation,
    executionSlotHeld = false,
  ): Promise<void> {
    if (
      (!executionSlotHeld && task.executionPromise)
      || (task.executionActivation && task.executionActivation !== transferredActivation)
    ) {
      throw new ExecutionAdmissionInFlightError(task.agentSessionId);
    }
    let prepared: ReturnType<TaskExecutor["prepareExecution"]>;
    try {
      prepared = this.prepareExecution(task, agent);
    } catch (error) {
      // 직접 길의 준비 실패는 예전처럼 호출자에게 던진다. 이 클래스가 세운 시동 장벽은 호출자(시작
      // 함수)가 거둔다. 재개 길이 넘긴 장벽만 오류 종료로 끝낸다.
      if (!transferredActivation || this.ownedStartBarriers.has(transferredActivation)) throw error;
      holdActivation(task, transferredActivation);
      const promise = this.handleExecutionFailure(task, transferredActivation, error);
      return executionSlotHeld ? promise : this.holdExecutionSlot(task, promise);
    }

    const shouldDecideArrival = this.persistentArrivalRuntime(task) !== undefined;
    const applyingFrom = task.persistentGeneration?.pending?.applyingFrom;
    const needsGenerationReconciliation = applyingFrom !== undefined
      && task.codexThreadId !== applyingFrom;
    const prepareResume = (): BackendId => {
      prepareAntigravityResume(task, agent, effectiveTaskBackend(task, agent) === "antigravity"
        ? this.options.runnerProcessFactory?.antigravityWorkspace?.(task.agentSessionId) : undefined);
      beginGenerationRolloverIfPending(task, agent, this.options.modelCatalog, this.options.logger);
      return effectiveTaskBackend(task, agent);
    };
    if (!shouldDecideArrival && !needsGenerationReconciliation && !prepared.backendSync) {
      return this.startPreparedExecution(
        task,
        agent,
        prepared,
        prepareResume(),
        transferredActivation,
        executionSlotHeld,
      );
    }

    const activation = this.supportsExecutionRegistration()
      ? transferredActivation ?? createExecutionActivation()
      : transferredActivation;
    holdActivation(task, activation);

    const execution = (async () => {
      try {
        await prepared.backendSync;
        if (shouldDecideArrival) await this.decidePersistentArrival(task);
        await reconcileGenerationBeforeExecution(task, this.options.persistence);
        await this.startPreparedExecution(
          task,
          agent,
          prepared,
          prepareResume(),
          activation,
          true,
        );
      } catch (error) {
        await this.handleExecutionFailure(task, activation, error);
      }
    })();
    return executionSlotHeld ? execution : this.holdExecutionSlot(task, execution);
  }

  private startPreparedExecution(
    task: Task,
    agent: AgentProfile,
    prepared: ReturnType<TaskExecutor["prepareExecution"]>,
    backend: BackendId,
    transferredActivation: ExecutionActivation | undefined,
    executionSlotHeld: boolean,
  ): Promise<void> {
    if (!this.supportsExecutionRegistration()) {
      return this.startExecutionWithoutRegistration(
        task,
        agent,
        backend,
        prepared.retainedRunner,
        transferredActivation,
        executionSlotHeld,
      );
    }

    const activation = transferredActivation ?? createExecutionActivation();
    holdActivation(task, activation);
    const promise = this.startRecordedExecution(
      task,
      agent,
      backend,
      prepared.retainedRunner,
      () => {
        activation.resolve();
        releaseActivationSlot(task, activation);
      },
    ).catch(async (err: unknown) => {
      if (err instanceof RunnerOrphanedSpawnError) {
        await activation.reject(err);
        releaseActivationSlot(task, activation);
        this.options.logger.error(
          { err, sessionId: task.agentSessionId, proof: err.proof },
          "Spawned runner parent initialization failed; recovery owns the live child",
        );
        return;
      }
      releaseActivationSlot(task, activation);
      if (isTerminalTaskStatus(task.status)) {
        await activation.reject(err);
        return;
      }
      await this.handleExecutionFailure(task, activation, err);
    });
    return executionSlotHeld ? promise : this.holdExecutionSlot(task, promise);
  }

  private prepareExecution(
    task: Task,
    agent: AgentProfile,
  ): { retainedRunner: TaskRunnerRuntime | undefined; backendSync?: Promise<void> } {
    const retainedRunner = task.runnerRetainedForDetachedWork === true
      ? task.runner
      : undefined;
    if (task.runner && !retainedRunner) {
      throw concurrentExecutionError(task);
    }
    const presetRuntime = applyModelPresetRuntime(task, agent, this.options.modelCatalog);
    if (presetRuntime === "preset_unavailable") {
      this.options.logger.warn(
        {
          sessionId: task.agentSessionId,
          modelPreset: task.modelPreset,
          fallbackBackend: task.recordedModelBackend ?? agent.backend,
          profileEnvFallback: agent.env !== undefined,
        },
        task.recordedModelBackend
          ? "Persisted model preset is unavailable; using the recorded backend"
          : "Persisted model preset is unavailable; using the profile backend",
      );
    }
    let backendSync: Promise<void> | undefined;
    if (presetRuntime === "applied" && task.modelPresetBackend !== undefined
      && task.modelPresetBackend !== task.recordedModelBackend) {
      const backend = task.modelPresetBackend;
      const entry = buildModelBackendMetadataEntry(backend);
      backendSync = this.options.persistence.enqueueMetadataEffect(task.agentSessionId, entry, {
        replaceExistingType: "model_backend",
        waitForAck: true,
      }).then((eventId) => {
        task.metadata = withMetadataEntry(task.metadata, entry);
        task.recordedModelBackend = backend;
        if (eventId !== null) task.lastEventId = eventId;
      }).catch((err: unknown) => {
        this.warnTask(task, err, "model backend metadata persistence failed");
      });
    }
    return { retainedRunner, backendSync };
  }

  /** 도착 판정의 조건을 모두 채울 때만 판정에 쓸 런타임을 돌려준다. */
  private persistentArrivalRuntime(task: Task): PersistentDecisionRuntime | undefined {
    const runtime = this.options.persistentDecisionRuntime;
    if (!runtime || !this.options.modelCatalog || task.persistent !== true) return undefined;
    if (
      hasUnappliedOrNonArrivalPendingGeneration(task)
      || task.runnerRetainedForDetachedWork === true
    ) return undefined;
    const firstIntervention = sortInterventionsByPriority(task.interventionQueue)[0];
    if (!firstIntervention || isRuntimeFollowup(firstIntervention)) return undefined;
    return isCacheKeepaliveInput(firstIntervention) ? undefined : runtime;
  }

  /** 판정 입력을 만들어 판정하고 기록한다. 판정을 못 내리면 건너뛰고 undefined다. */
  private async decideAndRecordPersistent(
    runtime: PersistentDecisionRuntime,
    request: Parameters<typeof buildPersistentDecisionInput>[0],
    keepaliveResult?: ReturnType<typeof keepaliveResultFor>,
  ): Promise<ReturnType<typeof decidePersistentGeneration> | undefined> {
    const { task, trigger } = request;
    let decision;
    try {
      const input = await buildPersistentDecisionInput(request, {
        db: this.options.db,
        modelCatalog: this.options.modelCatalog!,
        ...(runtime.lookup ? { lookup: runtime.lookup } : {}),
        providerUsage: runtime.providerUsage,
        logger: this.options.logger,
      });
      decision = decidePersistentGeneration(input);
    } catch (err) {
      this.options.logger.warn(
        { sessionId: task.agentSessionId, trigger, err },
        "persistent decision skipped",
      );
      return undefined;
    }
    await this.recordPersistentDecision(task, trigger, decision, keepaliveResult);
    return decision;
  }

  private persistentTargetReasoningEffort(task: Task, targetPreset: string) {
    return persistentSelectionForTarget(
      task,
      targetPreset,
      this.options.modelCatalog?.snapshot().persistent_defaults.fallback_models ?? [],
    )?.reasoning_effort;
  }

  private async decidePersistentArrival(task: Task): Promise<void> {
    const runtime = this.persistentArrivalRuntime(task);
    if (!runtime) return;
    const decision = await this.decideAndRecordPersistent(
      runtime,
      { task, trigger: "arrival", now: new Date() },
    );
    if (decision?.action !== "new_generation" || !decision.target_preset) return;
    if (!task.codexThreadId && decision.rule !== "arrival.current_exhausted") return;

    const reasoningEffort = this.persistentTargetReasoningEffort(task, decision.target_preset);
    const existingPending = task.persistentGeneration?.pending;
    if (
      existingPending?.applyingFrom !== undefined
      && existingPending.targetModelPreset === decision.target_preset
      && (existingPending.targetReasoningEffort ?? null) === (reasoningEffort ?? null)
    ) return;
    await runtime.persistentSessions.requestGenerationRollover(
      task.agentSessionId,
      generationRolloverRequest(decision.target_preset, reasoningEffort, decision.rule),
    );
  }

  private async decidePersistentTurnEnd(
    task: Task,
    completeEvent: SSEEventPayload,
    interventions: readonly InterventionMessage[],
  ): Promise<void> {
    const runtime = this.options.persistentDecisionRuntime;
    if (!runtime || !this.options.modelCatalog || task.persistent !== true) return;

    const now = new Date();
    const lastCallEndedAt = completeEventEndedAt(completeEvent);
    const decision = await this.decideAndRecordPersistent(
      runtime,
      { task, trigger: "turn_end", now, ...(lastCallEndedAt ? { lastCallEndedAt } : {}) },
      keepaliveResultFor(completeEvent, interventions),
    );
    if (!decision) return;
    await runtime.scheduleService.deleteCacheKeepaliveSchedules(task.agentSessionId);
    if (decision.action === "schedule_keepalive" && decision.wake_at) {
      await runtime.scheduleService.scheduleCacheKeepalive(
        task.agentSessionId,
        decision.wake_at,
        now,
      );
    }
  }

  private async recoverFailedTurn(
    task: Task,
    reason: string,
    inputs: readonly InterventionMessage[],
  ): Promise<void> {
    if (task.status !== "error" || task.terminalEventId === undefined) return;

    try {
      if (task.persistent === true) {
        const runtime = this.options.persistentDecisionRuntime;
        if (!runtime) return;
        await runtime.persistentSessions.requestGenerationRollover(task.agentSessionId, {
          reasoningEffort: task.reasoningEffort,
          reason,
        });
      } else {
        queueAntigravityRollover(task, reason);
      }
      task.interventionQueue.unshift(...inputs);
    } catch (error) {
      this.warnTask(task, error, "Turn rollover request failed");
    }
  }

  private async decidePersistentLimitHit(task: Task, webhookOwnsRetry: boolean): Promise<void> {
    const runtime = this.options.persistentDecisionRuntime;
    if (
      !runtime
      || !this.options.modelCatalog
      || task.persistent !== true
      || task.terminationReason !== "limit_hit"
    ) return;

    const now = new Date();
    const limitResetAt = task.rateLimitStopInfo?.resetsAt;
    const decision = await this.decideAndRecordPersistent(
      runtime,
      { task, trigger: "limit_hit", now, ...(limitResetAt !== undefined ? { limitResetAt } : {}) },
    );
    if (!decision) return;

    if (decision.action === "new_generation" && decision.target_preset) {
      await runtime.persistentSessions.requestGenerationRollover(
        task.agentSessionId,
        generationRolloverRequest(
          decision.target_preset,
          this.persistentTargetReasoningEffort(task, decision.target_preset),
          decision.rule,
        ),
      );
    }

    const scheduleAt = decision.action === "new_generation"
      ? now
      : decision.action === "wait_until" && decision.wake_at
        ? new Date(decision.wake_at)
        : undefined;
    if (!webhookOwnsRetry && scheduleAt && task.terminalEventId !== undefined) {
      const scheduleArgs = [task.agentSessionId, task.terminalEventId, scheduleAt, now] as const;
      if (decision.action === "new_generation") {
        await runtime.scheduleService.scheduleResumeAfterLimit(
          ...scheduleArgs,
          "사용 가능한 대체 모델로 이전 지시와 미완료 작업을 이어서 진행해주세요.",
        );
      } else {
        await runtime.scheduleService.scheduleResumeAfterLimit(...scheduleArgs);
      }
    }
  }

  private async recordPersistentDecision(
    task: Task,
    trigger: DecisionTrigger,
    decision: ReturnType<typeof decidePersistentGeneration>,
    keepaliveResult?: {
      input_tokens: number;
      cached_input_tokens: number;
      cache_hit: boolean;
    },
  ): Promise<void> {
    const event = {
      type: "debug",
      kind: "persistent_decision",
      trigger,
      action: decision.action,
      ...(decision.target_preset ? { target_preset: decision.target_preset } : {}),
      ...(decision.wake_at ? { wake_at: decision.wake_at } : {}),
      rule: decision.rule,
      reason: decision.reason,
      inputs_snapshot: decision.inputs_snapshot,
      ...(keepaliveResult ? { keepalive_result: keepaliveResult } : {}),
      timestamp: Date.now() / 1_000,
    } as unknown as SSEEventPayload;
    try {
      await this.options.persistence.enqueueEvent(
        task.agentSessionId,
        event,
        undefined,
        task.executionRegistration?.registrationId,
      );
    } catch {
      this.options.logger.warn(
        { sessionId: task.agentSessionId, trigger, failureKind: "record" },
        "persistent decision record skipped",
      );
    }
  }

  private applyAccountAccess(task: Task, agent: AgentProfile, backend: BackendId, decision: HostDecision): void {
    const scopes = readAccountScopes(decision.accountScopeByBackend);
    task.accountScopeByBackend = scopes;
    if (backend === "codex" || backend === "antigravity") {
      if (scopes[backend].kind !== "all" && (!this.options.nodeId ||
          !allowsAccount(scopes[backend], "node:" + this.options.nodeId))) {
        throw new Error(hostMessages(task.replyLanguage).accountDenied);
      }
    } else if (backend === "claude" && scopes.claude.kind === "accounts") {
      const provider = usageProviderForExecution(backend, task.model ?? agent.model ?? null,
        task.modelPreset, this.options.modelCatalog?.snapshot());
      const env = task.modelPresetBackend !== undefined ? task.modelPresetEnv : agent.env;
      if (!isClaudeAccountPoolTarget(backend, provider, env)) {
        throw new Error(hostMessages(task.replyLanguage).accountDenied);
      }
    }
  }

  private async takeOrCreateRunner(
    task: Task,
    agent: AgentProfile,
    backend: BackendId,
    retainedRunner: TaskRunnerRuntime | undefined,
  ): Promise<TaskRunnerRuntime> {
    const previousTools = task.explicitTools;
    const deliveries = task.interventionQueue.flatMap(message => message.deliveryId ? [message.deliveryId] : []);
    const admission = task.executionActivation?.admissionMessage?.deliveryId;
    if (admission && !deliveries.includes(admission)) deliveries.push(admission);
    const decision = await this.options.turnAccess?.(task.agentSessionId, deliveries);
    if (decision) this.applyAccountAccess(task, agent, backend, decision);
    const requiresIsolation = task.requiredExecutionTier === "restricted" || decision?.requiredTier === "restricted";
    if (requiresIsolation) {
      if (this.options.sandboxReady?.() === false) {
        throw new SessionIsolationUnavailableError("This worker's sandbox toolchain is unavailable");
      }
      if (process.platform !== "linux") {
        throw new SessionIsolationUnavailableError("Non-Admin sessions require a Linux sandbox");
      }
      if (!this.options.sessionIsolation) {
        throw new SessionIsolationUnavailableError("Non-Admin sessions require SESSION_ISOLATION_MODE=enforce");
      }
      if (!VERIFIED_SANDBOX_BACKENDS.includes(backend) ||
          !VERIFIED_SANDBOX_BACKENDS.includes(task.sessionType ?? backend)) {
        throw new SessionIsolationUnavailableError("Non-Admin sessions require the Claude sandbox runner");
      }
    }
    if (decision || requiresIsolation) {
      task.summaryRun = decision?.summaryRun;
      const tools = explicitTools(
        requiresIsolation && !decision?.summaryRun
          ? { nonAdminOwner: true, profileAllowListed: false, requiredTier: "restricted" }
          : decision!,
        backend, agent, task,
      );
      if (tools) task.explicitTools = tools;
      else delete task.explicitTools;
    }
    const desiredIsolation = await this.resolveRunnerIsolation(task, requiresIsolation);
    let reusableRunner = retainedRunner;
    if (reusableRunner && (
      JSON.stringify(previousTools) !== JSON.stringify(task.explicitTools) ||
      reusableRunner.engine.backendId !== backend
      || !runnerIsolationAllowsReuse(reusableRunner.isolation, desiredIsolation)
      || task.activeGenerationRollover?.reason === SESSION_MODEL_FALLBACK_REASON
      || dispatcherInitializationFailed(reusableRunner.dispatcher)
    )) {
      await reusableRunner.dispatcher.close();
      releaseTaskRunner(task, reusableRunner);
      reusableRunner = undefined;
    }
    if (!reusableRunner && desiredIsolation.tier === "restricted"
      && this.options.runnerProcessFactory?.isolationSupported !== true) {
      // restricted는 격리를 실제로 준비하는 러너 프로세스 경로 전용이다.
      // 준비 능력이 없으면 in-process로도, 일반 러너로도 내려가지 않는다.
      throw new SessionIsolationUnavailableError(
        `${SESSION_ISOLATION_UNAVAILABLE}: restricted execution requires an isolation-capable runner process path`,
      );
    }
    let runner = reusableRunner ?? (this.options.runnerProcessFactory
      ? this.options.runnerProcessFactory(task, agent, backend)
      : createInProcessTaskRunnerRuntime(
          this.options.engineFactory(agent, backend, task.agentSessionId),
        ));
    if (reusableRunner) releaseTaskRunner(task, reusableRunner);
    if (!runner.isolation && desiredIsolation.tier === "restricted") {
      runner = createTaskRunnerRuntime(
        runner.engine,
        runner.dispatcher,
        runner.eventPersistence,
        desiredIsolation,
      );
    }
    return runner;
  }

  /**
   * 이번 턴의 격리 판정과 러너 재사용 기준. off(포트 미주입)와 LLM 세션은
   * 판정 호출 0회다. enforce + CLI 세션이면 정확히 한 번 부른다.
   */
  private async resolveRunnerIsolation(task: Task, requiresIsolation: boolean): Promise<RunnerIsolationIdentity> {
    const gate = this.options.sessionIsolation;
    if (!gate) return fullRunnerIsolation();
    if ((task.sessionType ?? "claude") !== "claude") {
      task.executionSecurity = undefined;
      return fullRunnerIsolation();
    }
    let decision: ExecutionSecurityDecision | null;
    try {
      decision = await gate.resolveDecision(
        task.agentSessionId,
        task.modelPreset ?? null,
      );
    } catch (error) {
      throw isolateGateFailure(error);
    }
    if (requiresIsolation) {
      decision = {
        sessionId: task.agentSessionId,
        tier: "restricted",
        policyVersion: 1,
        reason: "effective-permission",
        presetId: task.modelPreset ?? null,
      };
    }
    task.executionSecurity = decision ?? undefined;
    if (decision?.tier !== "restricted") return fullRunnerIsolation();
    try {
      const attachedWorktreeIds = await gate.worktreeAttachmentIds(
        task.agentSessionId,
        task.worktreeId,
      );
      return desiredRunnerIsolation(
        decision,
        executionPolicyDigest(gate.policyDigest(), decision),
        attachedWorktreeIds,
      );
    } catch (error) {
      throw isolateGateFailure(error);
    }
  }

  private startExecutionWithoutRegistration(
    task: Task,
    agent: AgentProfile,
    backend: BackendId,
    retainedRunner: TaskRunnerRuntime | undefined,
    activation?: ExecutionActivation,
    executionSlotHeld = false,
  ): Promise<void> {
    const execution = (async () => {
      let runner: TaskRunnerRuntime;
      try {
        runner = await this.takeOrCreateRunner(task, agent, backend, retainedRunner);
      } catch (error) {
        await this.handleExecutionFailure(task, activation, error);
        return;
      }
      const registrationId = runner.dispatcher.registrationId();
      if (registrationId !== undefined) clearRejectedTerminalMark(task, registrationId);
      await this.startExecutionWithRunner(task, agent, runner, activation, true);
    })();
    return executionSlotHeld ? execution : this.holdExecutionSlot(task, execution);
  }

  /**
   * Holds the task's execution slot for exactly as long as the execution runs.
   *
   * Recovery, intervention routing and auto-resume all read a present
   * `task.executionPromise` as "an execution is in flight". Nothing ever
   * cleared it when one finished, so a settled promise went on standing in for
   * a live execution: the offline replay of a finished runner turn was refused
   * for as long as the task stayed in memory, and that turn's output never
   * reached the user (260822 outage; lab scenario F9 logs
   * `blockedBy=execution_promise` on the replay it refused).
   *
   * Waiters are unaffected. Every reader either awaits the slot to drain -- and
   * an absent slot has already drained -- or asks whether an execution is
   * running, which is now the question the field actually answers.
   */
  private holdExecutionSlot(task: Task, promise: Promise<void>): Promise<void> {
    task.executionPromise = promise;
    const release = (): void => {
      if (task.executionPromise !== promise) return;
      task.executionPromise = undefined;
      endTurnStartSignal(task);
      if (this.fatalReadEnded.get(task) === promise) this.fatalReadEnded.delete(task);
      this.settleLateFatalEngineError(task, promise);
      void this.driveQueuedAfterTerminal(task);
    };
    void promise.then(release, release);
    return promise;
  }

  /**
   * Routes an execution-start failure to the one terminal outcome that owns it.
   *
   * A deterministic preparation failure (isolation policy, profile workspace)
   * fails identically on every retry. Restoring the previous terminal snapshot
   * would make the queued-input drain resume it forever, so this failure closes
   * its own input and becomes this attempt's error terminal instead.
   */
  private async handleExecutionFailure(
    task: Task,
    activation: ExecutionActivation | undefined,
    error: unknown,
    runner?: TaskRunnerRuntime,
  ): Promise<void> {
    if (await this.abandonRejectedAttempt(task, activation, error, runner)) return;
    let exhaustedTurnAccess = false;
    const admission = activation?.admissionMessage;
    if (error instanceof TurnAccessUnavailableError && admission &&
      await this.deliveryConsumption?.deferWebhookBeforeTurn(task, admission, error.message, "before_runner")) {
      removeInterventionMessage(task, admission);
    }
    if (error instanceof TurnAccessUnavailableError && task.interventionQueue.length > 0) {
      const count = (this.turnAccessFailures.get(task)?.count ?? 0) + 1;
      this.turnAccessFailures.set(task, { count });
      exhaustedTurnAccess = count > TURN_ACCESS_RETRY_DELAYS_MS.length;
      if (exhaustedTurnAccess) {
        task.queuedTerminalResumeBlocked = true;
        error = new Error(
          `${error.message} Automatic restart limit reached. Start the session or send another message to retry queued messages.`,
          { cause: error },
        );
      }
    } else {
      this.turnAccessFailures.delete(task);
    }
    const preparationFailure = executionPreparationFailure(error);
    await this.finishFailedExecution(task, activation, error, {
      restsOnPriorTerminal: !exhaustedTurnAccess && preparationFailure === undefined
        && activation?.hasFailureCompensation?.() === true,
      rejectOptions: !exhaustedTurnAccess && preparationFailure === undefined
        ? undefined
        : { skipFailureCompensation: true },
    });
  }

  /**
   * 받아들여지지 않은 거절이 아닌 실행 실패를 이번 시도의 종료로 올린다. 앞 종료에 기대는
   * 보상이 있으면 먼저 거절해 앞 종료를 되살리고, 되살아났으면 새 종료를 올리지 않는다.
   */
  private async finishFailedExecution(
    task: Task,
    activation: ExecutionActivation | undefined,
    error: unknown,
    { restsOnPriorTerminal, rejectOptions }: {
      restsOnPriorTerminal: boolean;
      rejectOptions?: { skipFailureCompensation: boolean };
    },
  ): Promise<void> {
    const preparationFailure = executionPreparationFailure(error);
    if (isolationPreparationFailureDetail(error) !== undefined) {
      this.options.reportIsolationRefusal?.(task.agentSessionId);
    }
    try {
      if (restsOnPriorTerminal) {
        await activation?.reject(error);
        if (isTerminalTaskStatus(task.status)) return;
      }
      await task.interruptRequest?.catch(() => false);
      if (task.terminationEventRecorded && task.terminationReason === "killed") return;
      this.clearPrematureUnknownTermination(task);
      // A deterministic preparation failure keeps its original code in the
      // terminal detail; the raw Error message alone drops it.
      await this.engineFailureRecovery.recoverFromOuterExecutionFailure(
        task,
        preparationFailure?.detail ?? error,
        preparationFailure?.detail ?? (error instanceof Error ? error.toString() : String(error)),
      );
      if (task.terminationEventRecorded !== true) task.completedAt = new Date();
      await this._finalize(task);
      if (preparationFailure !== undefined) {
        await this.settlePreparationFailure(task, activation, preparationFailure);
      }
    } finally {
      releaseActivationSlot(task, activation);
      if (activation && !restsOnPriorTerminal) {
        await activation.reject(error, rejectOptions);
      }
    }
  }

  /**
   * 실행 시도(실행 등록, 첫 메시지)가 받은 거절의 정리 의도를 공유 settleRejection으로
   * 실행한다. 중앙 상태를 오류로 덮는 의도가 없으면 이 시도만 접고 true를 돌려준다.
   * 덮는 의도가 있으면 false를 돌려주고, 호출자의 오류 종료 길이 그 의도를 실행한다.
   * 낡은 등록이나 소유 노드가 바뀐 거절은 결정 함수가 덮는 의도를 내지 않는다(R5).
   */
  private async abandonRejectedAttempt(
    task: Task,
    activation: ExecutionActivation | undefined,
    error: unknown,
    runner?: TaskRunnerRuntime,
  ): Promise<boolean> {
    const rejection = nodeResponseRejection(error);
    if (!rejection) return false;
    const attempted = runner !== undefined && task.runner === runner ? runner : undefined;
    const settled = await this.lifecycleTransition.settleRejection(task, rejection, null);
    if (mayMarkCentralError(settled)) return false;
    this.options.logger.warn(
      {
        sessionId: task.agentSessionId,
        cell: settled.decision.cell,
        intents: settled.decision.intents,
      },
      "server rejected the attempt; central state is left untouched",
    );
    try {
      // 이 시도가 붙인 러너를 닫는다. 로컬 소유 정리가 먼저 떼었어도 프로세스는 닫는다.
      if (attempted) {
        try {
          await attempted.dispatcher.close();
        } catch (closeError) {
          this.warnTask(task, closeError, "runner close failed while abandoning a rejected attempt");
        } finally {
          releaseTaskRunner(task, attempted);
        }
      }
      // 접힌 시도가 task를 실행도 러너도 등록도 없이 활성으로 남기면 그 task를 움직일
      // 것이 없다. 이 노드가 돌리지 않는 세션을 실행 중으로 알리거나 종료 때 중단 종료를
      // 올리지 않도록 로컬 소유를 정리한다(생성 길의 낡은 등록과 소유 노드 변경 거절).
      if (
        !(settled.decision.intents as readonly string[]).includes("release_local_ownership")
        && isActiveTaskStatus(task.status)
        && task.runner === undefined
        && task.executionRegistration === undefined
      ) {
        await this.lifecycleTransition.releaseLocalOwnershipThroughPorts(task);
      }
    } finally {
      releaseActivationSlot(task, activation);
      if (activation) {
        await activation.reject(error, { skipFailureCompensation: true });
      }
    }
    return true;
  }

  /**
   * An outer execution failure can unwind through `_consumeEventStream`'s
   * finally, where the still-running task is stamped with the placeholder
   * reason "unknown". `recordTerminationHint` then refuses to record the real
   * aborted reason. Clearing the placeholder lets the recovery below stamp it.
   */
  private clearPrematureUnknownTermination(task: Task): void {
    if (task.terminationReason !== "unknown" || task.terminationEventRecorded === true) {
      return;
    }
    task.terminationReason = undefined;
    task.terminationDetail = undefined;
  }

  /**
   * Closes the deliveries whose turn input never reached the SDK.
   *
   * They were never consumed, so they become uncertain/dead_letter rather than
   * consumed, and they leave the queue so no later drain replays them. Other
   * queued input is preserved; the next explicit start reopens the drain.
   */
  private async settlePreparationFailure(
    task: Task,
    activation: ExecutionActivation | undefined,
    failure: ExecutionPreparationFailure,
  ): Promise<void> {
    task.queuedTerminalResumeBlocked = true;
    const admission = activation?.admissionMessage;
    const owned = failure.interventions?.length
      ? failure.interventions
      : admission ? [admission] : [];
    if (owned.length === 0) return;
    if (activation) activation.admissionMessage = undefined;
    for (const message of owned) {
      removeInterventionMessage(task, message);
      await this.deliveryConsumption?.recordAdmissionFailure(task, message, failure.detail);
    }
  }

  private async driveQueuedAfterTerminal(task: Task): Promise<void> {
    const accessFailure = this.turnAccessFailures.get(task);
    const refusal = this.localWebhookRefusals.get(task);
    const onlyRefused = refusal && task.interventionQueue.length > 0 &&
      task.interventionQueue.every(message => refusal.messages.some(refused => matchesIntervention(message, refused)));
    if (onlyRefused && refusal.count > TURN_ACCESS_RETRY_DELAYS_MS.length) return;
    const failure = accessFailure ?? (onlyRefused ? refusal : undefined);
    const delayMs = failure && TURN_ACCESS_RETRY_DELAYS_MS[failure.count - 1];
    if (delayMs !== undefined && this.queuedTerminalResume && task.interventionQueue.length > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, delayMs).unref());
      // An explicit start or newer failure supersedes this scheduled restart.
      if (this.turnAccessFailures.get(task) !== accessFailure ||
        this.localWebhookRefusals.get(task) !== refusal) return;
    }
    const interventionBarrier = task.interruptRequest;
    if (interventionBarrier) {
      try {
        await interventionBarrier;
      } catch (error) {
        this.warnTask(task, error, "running intervention barrier failed after execution terminal");
      }
    }
    if (
      task.executionPromise
      || task.queuedTerminalResumeBlocked === true
      || !isTerminalTaskStatus(task.status)
      || task.interventionQueue.length === 0
    ) return;
    try {
      await this.queuedTerminalResume?.(task);
    } catch (error) {
      this.warnTask(task, error, "queued terminal delivery auto-resume failed");
    }
  }

  private async startRecordedExecution(
    task: Task,
    agent: AgentProfile,
    backend: BackendId,
    retainedRunner: TaskRunnerRuntime | undefined,
    resolveActivation: () => void,
  ): Promise<void> {
    task.executionRegistration = undefined;
    task.terminalDedupeIdentity = undefined;
    let runner: TaskRunnerRuntime | undefined;
    let proof: import("./execution_registration.js").RunnerExecutionIdentity | undefined;
    try {
      runner = await this.takeOrCreateRunner(task, agent, backend, retainedRunner);
      if (task.runner) {
        throw concurrentExecutionError(task);
      }
      this.attachRunner(task, runner);
      proof = await runner.dispatcher.prepareExecutionIdentity?.();
      if (!proof || !isCompleteRunnerExecutionIdentity(proof)) {
        throw new Error(`Runner identity proof unavailable: ${task.agentSessionId}`);
      }
      // 정본의 등록 번호가 이 시도의 등록과 다르면 낡은 등록의 거절이다. 새 실행의 중앙
      // 상태를 오류로 덮지 않고 이 시도만 접는다(R5, handleExecutionFailure).
      const responseContext = {
        call: "execution_registration",
        registrationId: proof.registrationId,
      } as const;
      let application: Awaited<ReturnType<
        EventPersistence["recordExecutionRegistrationAndWaitForApplication"]
      >>;
      try {
        application = await this.options.persistence.recordExecutionRegistrationAndWaitForApplication(
          task.agentSessionId,
          {
            registrationId: proof.registrationId,
            executionCommandId: proof.executionCommandId,
            reviewState: task.reviewState ?? "not_required",
            ...(task.pendingExecutionExpectedTerminalEventId === undefined
              ? {}
              : {
                  expectedTerminalEventId:
                    task.pendingExecutionExpectedTerminalEventId,
                }),
          },
        );
      } catch (error) {
        throw this.rejectionFromError(responseContext, error, task);
      }
      applyCanonicalSessionProjection(task, application.canonicalSession);
      const canonical = application.canonicalExecutionRegistration;
      if (!application.applied || !canonical
        || canonical.registrationId !== proof.registrationId
        || canonical.executionCommandId !== proof.executionCommandId) {
        throw new NodeResponseRejectedError(
          judgeNodeResponse(nodeResponseFactsFromApplication(responseContext, application)),
          `Execution registration rejected: ${task.agentSessionId}`,
        );
      }
      task.executionRegistration = {
        registrationId: proof.registrationId,
        executionCommandId: proof.executionCommandId,
      };
      clearRejectedTerminalMark(task, proof.registrationId);
      task.runnerTerminalFact = undefined;
      task.pendingExecutionExpectedTerminalEventId = undefined;
      resolveActivation();
      await runner.dispatcher.prepareSession(task.agentSessionId);
      await this._consumeEventStream(task, runner, agent);
    } catch (error) {
      if (runner && task.executionRegistration === undefined) {
        try {
          if (proof && runner.dispatcher.rollbackExecutionIdentity) {
            await runner.dispatcher.rollbackExecutionIdentity(proof);
          } else {
            await runner.dispatcher.close();
          }
        } finally {
          releaseTaskRunner(task, runner);
        }
      }
      throw error;
    }
  }

  /**
   * 응답 대신 던져진 오류를 응답 칸으로 가른다. 응답이 아닌 오류와 응답 없음은 그대로
   * 돌려주어 옛 실패 길을 탄다.
   */
  private rejectionFromError(
    context: NodeResponseContext,
    error: unknown,
    task: Task,
  ): unknown {
    const facts = nodeResponseFactsFromError(context, error);
    if (!facts || facts.route === "no_response") return error;
    return new NodeResponseRejectedError(
      judgeNodeResponse(facts),
      `${context.call} was rejected for ${task.agentSessionId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }

  /** 종료 응답의 정리 포트를 잇는다(거절된 등록 은퇴, 메모리 task 잊기, 정산 미결 닫기). */
  setTerminationCleanupPorts(ports: TerminationCleanupPorts): void {
    this.lifecycleTransition.setCleanupPorts(ports);
  }

  private supportsExecutionRegistration(): boolean {
    return typeof this.options.persistence.recordExecutionRegistrationAndWaitForApplication === "function";
  }

  async releaseRetainedClaudeRunner(task: Task): Promise<void> {
    await this.executorFinalizer.releaseRetainedClaudeRunner(task);
  }

  async releaseExpiredRetainedRunner(
    task: Task,
    registration: RunnerRegistration,
    recordedTerminal: boolean,
  ): Promise<import("./task_executor_finalizer.js").RetainedRunnerReleaseResult> {
    const registrationId = registration.registrationId;
    if (!registrationId) return "not_released";
    return await this.executorFinalizer.releaseExpiredRetainedRunner(
      task,
      registrationId,
      recordedTerminal,
    );
  }

  completeRetainedRunnerReleaseAfterTermination(
    task: Task,
    registration: RunnerRegistration,
  ): boolean {
    const registrationId = registration.registrationId;
    return typeof registrationId === "string"
      && this.executorFinalizer.completeRetainedRunnerReleaseAfterTermination(
        task,
        registrationId,
      );
  }

  /**
   * Reattaches the host to a terminal runner only long enough to ask the SDK
   * whether that process still owns detached background work. No execution
   * admission or foreground frame replay is created here.
   */
  async retainRegisteredDetachedRunner(
    task: Task,
    registration: RunnerRegistration,
  ): Promise<boolean> {
    // Recovery may retain only an already-terminal task with no current execution registration.
    // Finalization retention runs after the central ACK and has a separate lifecycle.
    if (!isTerminalTaskStatus(task.status) || task.executionRegistration !== undefined) {
      return false;
    }
    if (task.executionPromise !== undefined) return false;
    if (task.runnerReleaseClaim !== undefined) return false;
    const attached = task.runner;
    if (attached) {
      if (attached.dispatcher.registrationId() !== registration.registrationId) {
        return false;
      }
      const retention = await this.executorFinalizer.retainRunnerIfDetachedWorkActive(
        task,
        attached,
        true,
      );
      if (retention === "not_retained"
        && (attached.engine as { detachedClaudeRuntime?: boolean }).detachedClaudeRuntime === true
        && releaseTaskRunner(task, attached)) {
        await attached.dispatcher.detachHost();
      }
      return retention === "retained";
    }
    const runner = this.options.runnerProcessFactory?.recover?.(
      task,
      registration,
      "adopt",
    );
    if (!runner) throw new Error("runner process recovery factory unavailable");
    this.attachRunner(task, runner);
    const retention = await this.executorFinalizer.retainRunnerIfDetachedWorkActive(
      task,
      runner,
      true,
    );
    if (retention === "retained") {
      return true;
    }
    if (retention === "codex_inactive") return false;
    if (releaseTaskRunner(task, runner)) await runner.dispatcher.detachHost();
    return false;
  }

  startExecutionWithRunner(
    task: Task,
    agent: AgentProfile,
    runner: TaskRunnerRuntime,
    activation?: ExecutionActivation,
    executionSlotHeld = false,
  ): Promise<void> {
    if (task.runner) throw concurrentExecutionError(task);
    this.attachRunner(task, runner);
    holdActivation(task, activation);

    const promise = (async () => {
      await runner.dispatcher.prepareSession(task.agentSessionId);
      if (activation) {
        task.status = "running";
        releaseActivationSlot(task, activation);
        activation.resolve();
      }
      await this._consumeEventStream(task, runner, agent);
    })().catch(
      // _consumeEventStream 내부 try/catch가 못 잡는 외부 throw용 안전망.
      (err: unknown) => this.handleExecutionFailure(task, activation, err, runner),
    );
    return executionSlotHeld ? promise : this.holdExecutionSlot(task, promise);
  }

  /** Reattaches host-side consumption to an execution already owned by a runner child. */
  async recoverRunnerExecution(
    task: Task,
    agent: AgentProfile,
    runner: TaskRunnerRuntime,
    commandId?: string,
    mode: "adopt" | "replay" | "offline" = "adopt",
    manifestId?: string,
    runtimeEnvIdentity?: string,
  ): Promise<void> {
    return await this.recoverRunnerExecutionLocked(
      task,
      agent,
      runner,
      commandId,
      mode,
      manifestId,
      runtimeEnvIdentity,
    );
  }

  private recoverRunnerExecutionLocked(
    task: Task,
    agent: AgentProfile,
    runner: TaskRunnerRuntime,
    commandId?: string,
    mode: "adopt" | "replay" | "offline" = "adopt",
    manifestId?: string,
    runtimeEnvIdentity?: string,
    onPendingFramesReplayed?: () => void,
    terminalObservation?: RecoveredRunnerTerminalObservation,
    onAdoptionApplication?: (application?: RunnerAdoptionApplication) => void,
  ): Promise<void> {
    if (task.runner) {
      throw new Error(`Task ${task.agentSessionId} already has a runner`);
    }
    const frames = runner.dispatcher.recoverFrames?.(
      commandId,
      onPendingFramesReplayed,
    );
    if (!frames) throw new Error("runner dispatcher does not support execution recovery");
    this.attachRunner(task, runner, mode === "offline");
    if (mode === "offline") task.status = "running";
    const promise = (async () => {
      // Adoption must establish the same durable running projection as a new
      // turn before replaying runner frames. Every new adoption judgment gets
      // its own attempt UUID so a stored rejection is not replayed; an outbox
      // resend of the same event keeps its dedupe key.
      if (mode === "adopt") {
        // 잇기 전이를 기다리는 동안 이 실행이 끝나거나 바뀔 수 있다. 그 사이 도착한 응답은
        // 보낼 때의 실행에만 반영한다. 아래 settle은 이 값을 첫 await 전에 잡아 둔다.
        const { registrationId, attempt, responseContext } =
          this.prepareAdoption(task, runner, "startup_recovery_adopt");
        let application: Awaited<ReturnType<TaskExecutor["sendAdoptionTransition"]>>;
        try {
          application = await this.sendAdoptionTransition(task, commandId, registrationId);
        } catch (error) {
          // dead letter와 격리는 사유 없는 영구 거절이다. 응답으로 받아 같은 길로 가른다.
          const facts = nodeResponseFactsFromError(responseContext, error);
          if (facts && facts.route !== "no_response") {
            const verdict = await this.settleAdoptRejection(
              task,
              judgeNodeResponse(facts),
              attempt,
            );
            const response = adoptResponseOfVerdict(verdict);
            const answered: NodeAdoptionApplication = {
              applied: false,
              response,
              ...staleRegistrationMark(verdict),
            };
            onAdoptionApplication?.(answered);
            throw new NodeAdoptionRejectedError(
              task.agentSessionId,
              undefined,
              response,
              { cause: error },
            );
          }
          onAdoptionApplication?.();
          throw error;
        }
        const adoptVerdict = application.applied
          ? undefined
          : await this.settleAdoptRejection(task, judgeNodeResponse(
              nodeResponseFactsFromApplication(responseContext, application),
            ), attempt);
        const answered: NodeAdoptionApplication = adoptVerdict
          ? {
              applied: false,
              rejectionReason: application.rejectionReason,
              response: adoptResponseOfVerdict(adoptVerdict),
              ...staleRegistrationMark(adoptVerdict),
            }
          : application;
        onAdoptionApplication?.(answered);
        if (adoptVerdict) {
          const response = adoptResponseOfVerdict(adoptVerdict);
          const rejection = new NodeAdoptionRejectedError(
            task.agentSessionId,
            application.rejectionReason,
            response,
          );
          if (response === "retryable_rejection") {
            // 다시 될 수 있는 거절은 러너를 붙인 채 둔다. 프레임 통로도 함께
            // 붙잡아 둔다 — 여기서 놓으면 아이가 확인을 기다리다 멈춘 채로
            // 남고, 나중에 잇기가 적용돼도 그 턴의 출력이 오지 않는다.
            this.suspendedRecoveredExecutions.set(task, {
              agent,
              runner,
              frames,
              terminalObservation,
            });
          }
          throw rejection;
        }
        applyCanonicalSessionProjection(task, application.canonicalSession);
      }
      await this.consumeRecoveredRunnerFrames(
        task,
        agent,
        runner,
        frames,
        mode === "adopt",
        terminalObservation,
      );
    })();
    this.holdExecutionSlot(task, promise);
    return promise;
  }

  recoverRegisteredRunner(
    task: Task,
    registration: RunnerRegistration,
    commandId: string | undefined,
    mode: "adopt" | "replay" | "offline",
    onAttemptCreated?: (runner: TaskRunnerRuntime) => (() => void) | undefined,
    phaseObservation?: RunnerPhaseObservation,
    onAdoptionApplication?: (application?: RunnerAdoptionApplication) => void,
  ): Promise<void> {
    // 가드는 기존 호출 규약대로 동기 예외다. 재부착은 턴 판정을 다시 하지 않는다.
    return this.recoverRegisteredRunnerAfterGuard(
      task,
      registration,
      commandId,
      mode,
      onAttemptCreated,
      phaseObservation,
      onAdoptionApplication,
    );
  }

  private async recoverRegisteredRunnerAfterGuard(
    task: Task,
    registration: RunnerRegistration,
    commandId: string | undefined,
    mode: "adopt" | "replay" | "offline",
    onAttemptCreated?: (runner: TaskRunnerRuntime) => (() => void) | undefined,
    phaseObservation?: RunnerPhaseObservation,
    onAdoptionApplication?: (application?: RunnerAdoptionApplication) => void,
  ): Promise<void> {
    const config = registration.config;
    // 복구용 러너를 만들기 전에 거절한다. 오프라인 복구 dispatcher는 초기화하면서
    // 세션 writer lock을 이 프로세스 소유로 잡는다. 채택되지 않을 러너를 위해
    // 잠금을 잡지 않도록, 러너가 이미 붙어 있으면 여기서 끝낸다 (카드 #1265).
    if (task.runner) {
      throw new Error(`Task ${task.agentSessionId} already has a runner`);
    }
    // 격리는 실행이 시작될 때 정해지고, 진행 중인 실행은 시작할 때의 격리로 끝난다.
    // 판정이 바뀌었으면 다음 실행에서 takeOrCreateRunner가 이 러너를 닫고 새로 만든다.
    const runner = this.options.runnerProcessFactory?.recover?.(
      task,
      registration,
      mode,
      phaseObservation,
    );
    if (!runner) throw new Error("runner process recovery factory unavailable");
    const onPendingFramesReplayed = onAttemptCreated?.(runner);
    const terminalObservation = mode === "offline"
      ? recoveredRunnerTerminalObservation(task, registration)
      : undefined;
    // `recoverRunnerExecutionLocked` rejects synchronously when the task
    // already has a runner, so its refusal has to be caught around the call.
    // Attaching `.catch` alone left the recovery dispatcher -- and, for offline
    // recovery, the session writer lock it took -- owned by this process, and
    // the next spawn terminated the lock owner: soul-server itself (#1265).
    try {
      return await this.recoverRunnerExecutionLocked(
        task,
        config.agent,
        runner,
        commandId,
        mode,
        config.releaseManifestId ?? config.codeSha,
        config.runtimeEnvIdentity ?? `legacy:${config.codeSha}`,
        onPendingFramesReplayed,
        terminalObservation,
        onAdoptionApplication,
      );
    } catch (error) {
      await this.releaseUnadoptedRunner(task, runner, config.sessionId);
      throw error;
    }
  }

  /** 잇기 전이를 보내기 직전의 실행과 응답 판정에 쓸 맥락을 잡는다. */
  private prepareAdoption(
    task: Task,
    runner: TaskRunnerRuntime,
    call: NodeResponseContext["call"],
    executionSlot?: AdoptionAttempt["executionSlot"],
  ) {
    const registrationId = runner.dispatcher.registrationId();
    const attempt: AdoptionAttempt = {
      runner,
      status: task.status,
      executionCommandId: task.executionRegistration?.executionCommandId,
      ...(executionSlot ? { executionSlot } : {}),
      suspended: this.suspendedRecoveredExecutions.get(task),
      sentRegistrationId: registrationId ?? undefined,
      fenceRegistrationId: task.executionRegistration?.registrationId
        ?? task.runnerRecoveryRegistrationId
        ?? registrationId
        ?? undefined,
    };
    const responseContext: NodeResponseContext = {
      call,
      registrationId: registrationId ?? null,
      retained: task.runnerRetainedForDetachedWork === true,
    };
    return { registrationId, attempt, responseContext };
  }

  private sendAdoptionTransition(
    task: Task,
    commandId: string | undefined,
    registrationId: string | undefined,
  ) {
    return this.options.persistence.enqueueRunningTransitionAndWaitForApplication(
      task.agentSessionId,
      {
        reviewState: task.reviewState ?? "not_required",
        transitionId: `adopt:${commandId ?? task.lastEventId}:${randomUUID()}`,
        ...(registrationId ? { registrationId } : {}),
      },
    );
  }

  /**
   * Sends only the adoption transition for a runner that is already attached.
   *
   * A rejected adoption keeps the runner attached: the process still holds the
   * turn, and the next central check decides again with a fresh attempt UUID.
   * This path neither re-attaches nor recovers frames.
   */
  async adoptAttachedRunnerExecution(
    task: Task,
    commandId?: string,
  ): Promise<RunnerAdoptionApplication> {
    if (!task.runner) {
      throw new Error(`Task ${task.agentSessionId} has no attached runner to adopt`);
    }
    // 잇기 전이를 기다리는 동안 이 실행이 끝나거나 바뀔 수 있다(멈춘 실행의 치명 오류 종료 등).
    // 그 사이 도착한 응답은 보낼 때의 실행에만 반영한다.
    const { registrationId, attempt, responseContext } = this.prepareAdoption(
      task,
      task.runner,
      "attached_runner_adopt",
      { expected: task.executionPromise },
    );
    let application: Awaited<ReturnType<TaskExecutor["sendAdoptionTransition"]>>;
    try {
      application = await this.sendAdoptionTransition(task, commandId, registrationId);
    } catch (error) {
      const facts = nodeResponseFactsFromError(responseContext, error);
      if (!facts || facts.route === "no_response") throw error;
      const verdict = await this.settleAdoptRejection(
        task,
        judgeNodeResponse(facts),
        attempt,
      );
      const answered: NodeAdoptionApplication = {
        applied: false,
        response: adoptResponseOfVerdict(verdict),
        ...staleRegistrationMark(verdict),
      };
      return answered;
    }
    if (application.applied) {
      const sameExecution = adoptionTargetsSameExecution(
        task,
        attempt,
        this.suspendedRecoveredExecutions.get(task),
      );
      if (!sameExecution) {
        this.options.logger.info(
          { sessionId: task.agentSessionId, status: task.status },
          "adoption applied after the execution it was sent for ended; not projecting it onto the task",
        );
        return { applied: true, rejectionReason: application.rejectionReason };
      }
      applyCanonicalSessionProjection(task, application.canonicalSession);
      this.resumeSuspendedRecoveredExecution(task);
      return { applied: true, rejectionReason: application.rejectionReason };
    }
    const rejectedVerdict = await this.settleAdoptRejection(
      task,
      judgeNodeResponse(nodeResponseFactsFromApplication(responseContext, application)),
      attempt,
    );
    const response = adoptResponseOfVerdict(rejectedVerdict);
    // 사유로 가른 분류와 같으면 분류를 싣지 않는다. 낡은 등록처럼 사유만으로 가를 수
    // 없는 거절만 분류를 싣는다.
    const answered: NodeAdoptionApplication = {
      applied: false,
      rejectionReason: application.rejectionReason,
      ...(response === classifyRunnerAdoptRejection(application.rejectionReason)
        ? {}
        : { response }),
      ...staleRegistrationMark(rejectedVerdict),
    };
    return answered;
  }

  /**
   * 잇기(시동 복구 잇기, 붙은 러너 잇기)가 받은 거절의 정리 의도를 실행한다. 중앙 세션
   * 유무를 모르면 확인해 다시 판정하고, 중앙 상태를 오류로 덮는 의도는 그 task의 오류
   * 종료로 올린다. 낡은 등록이나 소유 노드가 바뀐 거절에는 결정 함수가 덮는 의도를 내지
   * 않는다(R5). 러너 거둠과 나중에 다시 시도는 돌려준 응답 분류로 러너 복구가 한다.
   *
   * 로컬 소유 정리는 여기서 하지 않는다. 러너를 떼고 task를 잊으면 러너 복구의 중앙 확인이
   * 그 세션을 보지 못해 러너 프로세스를 거두지 못한다. 중앙 세션이 없으면 중앙 확인이
   * 「중앙 줄 없음」으로 거두며, 거둠이 러너를 놓고 task를 잊어 로컬 소유 정리를 함께 한다.
   * 같은 까닭으로 중앙 세션이 없으면 오류 종료도 올리지 않는다. 받을 세션이 없고, 그 종료의
   * 거절 정리가 로컬 소유를 정리해 거둠을 막는다.
   */
  private async settleAdoptRejection(
    task: Task,
    verdict: NodeResponseVerdict,
    attempt: AdoptionAttempt,
  ): Promise<NodeResponseVerdict> {
    const settled = await this.lifecycleTransition.judgeWithCentralSession(
      task,
      verdict,
      attempt.sentRegistrationId,
    );
    // 중앙 줄을 기다리는 사이 이 실행이 끝나고 자동 재개가 새 실행을 시작할 수 있다. 그 응답은
    // 보낼 때의 실행에만 반영한다. 이 검사는 await 없이 이어져 `persistExecutorFinalState`까지
    // 경계를 닫는다(그 뒤로는 await가 없다).
    if (!adoptionTargetsSameExecution(
      task,
      attempt,
      this.suspendedRecoveredExecutions.get(task),
    )) {
      this.options.logger.info(
        { sessionId: task.agentSessionId, status: task.status },
        "adoption rejection settled after the execution it was sent for ended; not marking the task",
      );
      return settled;
    }
    if (
      (settled.decision.intents as readonly string[]).includes("mark_central_error")
      && settled.facts.centralSession !== "absent"
      && task.terminationEventRecorded !== true
    ) {
      try {
        this.engineFailureRecovery.recoverFromSynthesizedFailure(
          task,
          `runner adoption was rejected (${settled.decision.cell})`,
        );
        task.completedAt = new Date();
        // 수화된 실행 등록이 없어도 거절된 그 러너 등록으로 종료를 지켜, 낡은 등록의 오류가
        // 새 실행의 중앙 상태를 덮지 않게 한다(R5). 보낼 때 잡아 둔 등록으로 지킨다.
        const adoptedRegistrationId = attempt.fenceRegistrationId;
        // 워크트리 점유로 끊김 중단 세션을 닫는 오류 종료는 세션의 끝남이라 완료를 알린다
        // (합의 모형 M:239-240, :357-365, :415-417, :310-313). 영구 거절과 격리의 오류 표시는 알리지 않는다.
        // 다음 훑기의 거둠이 부른 세션을 지우므로 여기서 알린다.
        const notifies = settled.facts.reason === "worktree_busy";
        const persistence = await this.lifecycleTransition.persistExecutorFinalState(task, true, {
          ...(notifies ? { settleCompletion: true } : {}),
          ...(adoptedRegistrationId === undefined ? {} : { registrationId: adoptedRegistrationId }),
        });
        if (notifies) {
          try {
            await this.lifecycleTransition.notifyCompletionIfApplied(task, persistence);
          } finally {
            this.lifecycleTransition.releaseSettlementHold(persistence);
          }
        }
      } catch (error) {
        this.warnTask(task, error, "central error marking failed after a rejected adoption");
      }
    }
    return settled;
  }

  /**
   * 잇기 거절로 멈춰 둔 프레임 소비를 다시 잇는다.
   *
   * 붙인 러너에 보낸 잇기 전이가 적용되면, 시동 복구 때 열어 둔 프레임 통로를
   * 이어서 소비해 턴의 출력과 종료를 평소 경로로 흘려보낸다. 러너가 그 사이
   * 교체됐거나 이미 닫혔으면 아무것도 하지 않는다.
   */
  private resumeSuspendedRecoveredExecution(task: Task): void {
    const suspended = this.suspendedRecoveredExecutions.get(task);
    if (!suspended) return;
    this.suspendedRecoveredExecutions.delete(task);
    if (task.runner !== suspended.runner) return;
    if (suspended.runner.dispatcher.isClosed?.() === true) return;
    if (!suspended.runner.dispatcher.hasActiveExecution()) return;
    if (task.executionPromise) return;
    const promise = this.consumeRecoveredRunnerFrames(
      task,
      suspended.agent,
      suspended.runner,
      suspended.frames,
      true,
      suspended.terminalObservation,
    );
    this.holdExecutionSlot(task, promise);
    void promise.catch((error: unknown) => {
      this.warnTask(task, error, "resumed recovered runner execution failed");
    });
  }

  /**
   * Releases a recovery runner handle that never became the task's execution.
   *
   * `recover()` builds a dispatcher before anything has decided the adoption is
   * allowed, and that dispatcher registers the session's durable event stream
   * on the shared mux straight away. When adoption rejects before ownership,
   * no one holds a reference to that dispatcher any more: `task.runner` was
   * never assigned, so no later cleanup can reach it.
   * The stream registration outlives the attempt, the next dispatcher for the
   * same session fails to register at all, and the session goes on to accept a
   * user turn that it can never answer -- one user message, no assistant reply
   * (260822 outage; lab scenario F9).
   *
   * Only what the attempt itself took is given back. The child process keeps
   * running and, critically, keeps its host request channel: a runner mid-tool
   * is waiting on a host request, and aborting that leaves the tool without a
   * result -- the turn then never finishes and its output never reaches the
   * user (lab F9 regression, old turn stuck at tool_start with no tool_result).
   *
   * That includes the offline recovery writer lock. It is owned by this
   * process, and a rejected recovery that kept it made the next spawn for the
   * session terminate the lock owner -- soul-server itself (card #1265).
   */
  private async releaseUnadoptedRunner(
    task: Task,
    runner: TaskRunnerRuntime,
    sessionId: string,
  ): Promise<void> {
    if (task.runner === runner) return;
    try {
      if (runner.dispatcher.releaseUnadoptedRecovery) {
        await runner.dispatcher.releaseUnadoptedRecovery();
      } else {
        await runner.dispatcher.releaseEventStreamRegistration?.();
      }
    } catch (err) {
      this.options.logger.warn(
        { err, sessionId },
        "unadopted runner host resource release failed; the stream or writer lock may stay held",
      );
    }
  }

  /**
   * Turn 시퀀스 drain (B-4 multi-turn). 분석 캐시
   * `20260517-1410-codex-ts-folder-resume-intervene.md` §D-3 상태도.
   *
   * codex SDK는 turn-level steer를 지원하지 않으므로 *각 turn = 새 thread.runStreamed()*.
   * 첫 turn은 task.prompt + startThread, 후속 turn은 dequeue된 intervention.text +
   * resumeThread(task.codexThreadId).
   *
   * 게이트:
   *   - generator 정상 종료 + foreground runtime pending → status="error" → loop 종료.
   *   - generator 정상 종료 + status="running" + queue empty → status="completed" → loop 종료.
   *   - generator 정상 종료 + status="running" + queue 비어있지 않음 → dequeue → 다음 turn.
   *   - generator throw + distinct accepted successor owner → 같은 execution에서 다음 대화 진입.
   *   - generator throw + successor owner 증거 없음 → status="error" → loop 종료.
   *   - 외부에서 status="interrupted" 박힘 (cancelTask) → loop 종료.
   *
   * codex_adapter는 같은 인스턴스에서 연속 turn 호출 안전 (concurrent 가드는 turn 종료 시
   * currentTurn=null로 reset, codex_adapter.ts:167-168).
   */
  private resolveModelPriceVersion(_task: Task): string | null {
    return this.options.modelCatalog?.snapshot().price_snapshot?.price_version ?? null;
  }

  private async _consumeEventStream(
    task: Task,
    runner: TaskRunnerRuntime,
    agent: AgentProfile,
  ): Promise<void> {
    const activeOnEntry = isActiveTaskStatus(task.status);
    await persistUnavailablePresetFailure(task, this.options.persistence);
    if (task.activeGenerationRollover) {
      if (!this.options.sessionMutations) {
        throw new Error("Session mutation host is required for persistent generation rollover");
      }
      await commitGenerationStart(
        task,
        this.options.persistence,
        this.options.sessionMutations,
        this.resolveModelPriceVersion(task),
      );
    }
    // 첫 턴 준비 중 멈춤이나 삭제가 왔으면 첫 턴을 보내지 않는다. 세대 넘김은
    // 이미 멈춘 채 진입한 경우에도 시작을 알리지 않고 다음 실행이 잇는다.
    const stoppedInGenerationWindow = (): boolean =>
      (activeOnEntry || task.activeGenerationRollover !== undefined)
      && !isActiveTaskStatus(task.status);
    let preview: { ids: string[]; decision: HostDecision } | undefined;
    const queued = task.interventionQueue.length > 0;
    // Preserve the initial builder's queue ownership and the Stop check after
    // preparation. Preview the batch without removing allowed messages.
    if (queued && !stoppedInGenerationWindow() && this.options.turnAccess) {
      const batch = dequeueNextTurnInterventions({...task});
      const ids = batch.flatMap(message => message.deliveryId ? [message.deliveryId] : []);
      if (ids.length) {
        const decision = await this.options.turnAccess(task.agentSessionId, ids);
        const kept = await this.filterDeniedDeliveries(task, batch, decision);
        preview = { ids: kept.flatMap(message => message.deliveryId ? [message.deliveryId] : []), decision };
        if (kept.length !== batch.length) {
          task.interventionQueue = task.interventionQueue.filter(message => !batch.includes(message) || kept.includes(message));
        }
      }
    }
    this.turnAccessFailures.delete(task);
    const empty = queued && task.interventionQueue.length === 0;
    if (empty && !stoppedInGenerationWindow()) task.status = "completed";
    const initialTurnInput = empty || stoppedInGenerationWindow()
      ? undefined
      : await this.turnInputBuilder.prepareInitialTurnInput(task, agent);
    if (initialTurnInput?.generationRollover && !stoppedInGenerationWindow()) {
      if (!initialTurnInput.generationCheckpointStats) {
        throw new Error("Generation rollover input is missing checkpoint statistics");
      }
      await publishGenerationStarted(
        task,
        initialTurnInput.generationCheckpointStats,
        this.options.persistence,
      );
    }
    const endedTurnReceipts: TaskDeliveryTurnReceipt[] = [];
    try {
      if (initialTurnInput && !stoppedInGenerationWindow()) {
        await this.consumeTurnLoop(
          task,
          agent,
          runner,
          initialTurnInput,
          endedTurnReceipts,
          true,
          preview,
        );
      } else {
        const unstarted = initialTurnInput?.interventions;
        if (unstarted?.length) {
          task.interventionQueue = [...unstarted, ...task.interventionQueue];
        }
        // 멈춤이 종료를 올리는 중이면 그 마무리를 기다린다. 먼저 마무리하면 종료가 두 번 오른다.
        await task.interruptRequest?.catch(() => false);
      }
    } catch (error) {
      // Let an in-flight user stop record its reason before finalization can
      // stamp the still-running task with an unknown placeholder.
      await task.interruptRequest?.catch(() => false);
      throw error;
    } finally {
      if (task.terminationEventRecorded !== true) task.completedAt = new Date();
      await this._finalize(task, endedTurnReceipts);
    }
  }

  private async filterDeniedDeliveries(task: Task, messages: InterventionMessage[], decision: HostDecision) {
    const denied = new Set(decision.deniedDeliveryIds);
    if (!denied.size) return messages;
    const remaining: InterventionMessage[] = [];
    for (const message of messages) {
      if (!message.deliveryId || !denied.has(message.deliveryId)) {
        remaining.push(message);
        continue;
      }
      await this.deliveryConsumption?.recordAdmissionFailure(task, message,
        "BACKEND_ACCOUNT_USE_DENIED: " + hostMessages(task.replyLanguage).steeringDenied);
    }
    return remaining;
  }

  private async consumeTurnLoop(
    task: Task,
    agent: AgentProfile,
    runner: TaskRunnerRuntime,
    initialTurnInput: TaskTurnInput | InterventionMessage[],
    endedTurnReceipts: TaskDeliveryTurnReceipt[],
    checkedAtLaunch = false,
    preview?: { ids: string[]; decision: HostDecision },
  ): Promise<void> {
    let pending = initialTurnInput;
    let firstTurn = checkedAtLaunch;
    let previousSteeringTurn: { turnId: string; registrationId: string; restricted: boolean } | undefined;

    const replayedUnconsumedRuntimeFollowups = new Set<string | InterventionMessage>();
    const pendingExactRuntimeFollowupReplays: InterventionMessage[] = [];
    while (true) {
      const activeBeforePreparation = isActiveTaskStatus(task.status);
      let currentTurnInterventions = Array.isArray(pending) ? pending : pending.interventions ?? [];
      const deliveries = currentTurnInterventions.flatMap(message => message.deliveryId ? [message.deliveryId] : []);
      let scopedSteering = false;
      if ((!firstTurn || deliveries.length > 0) && this.options.turnAccess) {
        // A delivery may have arrived while preparing input. Only reuse the
        // preflight for the exact ordered batch, and only on the first attempt.
        const decision = preview && preview.ids.length === deliveries.length &&
          preview.ids.every((id, index) => id === deliveries[index])
          ? preview.decision
          : await this.options.turnAccess(task.agentSessionId, deliveries);
        preview = undefined;
        const kept = await this.filterDeniedDeliveries(task, currentTurnInterventions, decision);
        if (kept.length !== currentTurnInterventions.length) {
          if (!kept.length) {
            if (task.interventionQueue.length) {
              pending = dequeueNextTurnInterventions(task);
              continue;
            }
            task.status = "completed";
            break;
          }
          currentTurnInterventions = kept;
          pending = kept;
        }
        this.applyAccountAccess(task, agent, runner.engine.backendId, decision);
        scopedSteering = decision.scopedSteering === true;
        if (decision.requiredTier === "restricted" && this.options.sandboxReady?.() === false) {
          throw new SessionIsolationUnavailableError("This worker's sandbox toolchain is unavailable");
        }
        if (decision.requiredTier === "restricted" &&
            (!VERIFIED_SANDBOX_BACKENDS.includes(runner.engine.backendId) ||
              !isEffectivePermissionIsolation(runner.isolation))) {
          if (!firstTurn && runner.engine.backendId === "claude" && scopedSteering) {
            task.interventionQueue = [...currentTurnInterventions, ...task.interventionQueue];
            task.status = "completed";
            break;
          }
          throw new SessionIsolationUnavailableError("The session now requires the Claude sandbox runner");
        }
        const next = explicitTools(decision, runner.engine.backendId, agent, task);
        if (Boolean(decision.summaryRun) !== Boolean(task.summaryRun)) {
          throw new Error(hostMessages(task.replyLanguage).hostChanged);
        }
        if (JSON.stringify(next) !== JSON.stringify(task.explicitTools)) {
          if (!firstTurn && (scopedSteering || previousSteeringTurn?.restricted)) {
            task.interventionQueue = [...currentTurnInterventions, ...task.interventionQueue];
            task.status = "completed";
            break;
          }
          throw new Error(hostMessages(task.replyLanguage).hostChanged);
        }
      }
      let turnInput: TaskTurnInput = Array.isArray(pending)
        ? await this.turnInputBuilder.prepareFollowupTurnInput(task, agent, pending)
        : pending;
      if (
        task.pendingClaudeBackendRolloverFrom !== undefined
        && turnInput.backendSessionRolloverFrom === undefined
      ) {
        turnInput = await this.turnInputBuilder.prepareBackendRolloverTurnInput(
          task,
          agent,
          turnInput,
          task.pendingClaudeBackendRolloverFrom,
          task.claudeBackendRolloverReason ?? "prompt_too_long",
        );
      }
      currentTurnInterventions = turnInput.interventions ?? [];
      if (activeBeforePreparation && !isActiveTaskStatus(task.status)) {
        task.interventionQueue = [...currentTurnInterventions, ...task.interventionQueue];
        await task.interruptRequest?.catch(() => false);
        break;
      }
      const rolloverCycleFromForTurn = turnInput.generationRollover
        ? undefined
        : task.claudeBackendRolloverCycleFrom ?? turnInput.backendSessionRolloverFrom;
      const contextRecovery = createClaudeContextRecoveryObservation();
      const compactedBeforeTurn = await this.compactClaudeContextIfNeeded(
        task,
        agent,
        runner,
        turnInput,
      );
      if (compactedBeforeTurn && currentTurnInterventions.length > 0) {
        await task.interruptRequest;
        pending = rejoinUnstartedInterventions(task, currentTurnInterventions);
        // Recheck the joined deliveries before executing them.
        continue;
      }
      firstTurn = false;
      const previousAssistantText = normalizeAssistantText(task.lastAssistantText);
      const isCacheKeepaliveTurn = currentTurnInterventions.some(isCacheKeepaliveInput);
      const turnReceipt = this.beginDeliveryTurn(task, currentTurnInterventions);
      let turnCompletedEvent: SSEEventPayload | undefined;
      let terminalEvent: SSEEventPayload | undefined;
      let terminalEventPersistedByRunner = false;
      let turnResponded = false;
      const turnStartEventId = task.lastEventId;
      const identity = {
        generation: task.activeGenerationRollover?.number ?? task.persistentGeneration?.number ?? 1,
        nativeId: task.activeGenerationRollover ? undefined : task.codexThreadId,
        modelPreset: task.modelPreset ?? "",
        model: task.model ?? "",
      };
      const willCompleteGeneration = (): boolean => Boolean(
        turnInput.generationRollover && task.activeGenerationRollover
        && task.codexThreadId && task.codexThreadId !== task.activeGenerationRollover.fromBackendSessionId,
      );
      const saveBootstrap = async (eventId: number | null, combineWithRollover: boolean): Promise<void> => {
        if (!terminalEvent) return;
        const update = captureGenerationBootstrap(task, terminalEvent, identity,
          contextRecovery.latestContextUsage?.usedTokens, eventId);
        if (update && combineWithRollover && task.persistentGeneration) {
          task.persistentGeneration = {
            ...task.persistentGeneration, bootstrap: update.bootstrap,
            ...(update.firstCall ? { firstCall: update.firstCall } : {}),
          };
        } else if (update) {
          await persistGenerationBootstrap(task, update, this.options.persistence);
        }
        if (task.persistent === true && update?.bootstrap.contextReset !== true) {
          await persistGenerationGrowth(task, terminalEvent, identity, eventId, this.options.persistence);
        }
      };
      const resolveTerminalEventId = async (acknowledgedId: number | null): Promise<number | null> => {
        if (acknowledgedId !== null || !terminalEvent || typeof this.options.db.readEvents !== "function") {
          return acknowledgedId;
        }
        try {
          const rows = await this.options.db.readEvents(task.agentSessionId, turnStartEventId, 20, [terminalEvent.type]);
          return rows.reduce<number | null>(
            (latest, row) => row.id > turnStartEventId && (latest === null || row.id > latest) ? row.id : latest,
            null,
          );
        } catch (error) {
          this.warnTask(task, error, "terminal event ID lookup failed");
          return null;
        }
      };
      const recordTerminalEvent = async (completesGeneration: () => boolean): Promise<void> => {
        const acknowledgedId = terminalEventPersistedByRunner
          ? await runner.dispatcher.waitForSessionAck()
          : await this.options.persistence.waitForSessionAck(task.agentSessionId);
        const eventId = await resolveTerminalEventId(acknowledgedId);
        if (eventId !== null) task.lastEventId = Math.max(task.lastEventId, eventId);
        await saveBootstrap(eventId, completesGeneration());
      };
      const scopedDeliveryIds = currentTurnInterventions.flatMap(message => message.deliveryId ? [message.deliveryId] : []);
      const turnId = scopedDeliveryIds.length && (scopedSteering || this.options.setSteeringTurn)
        ? randomUUID()
        : undefined;
      const registrationId = turnId
        ? task.executionRegistration?.registrationId ?? runner.dispatcher.registrationId()
        : undefined;
      try {
        if (turnId) {
          if (!registrationId || !this.options.setSteeringTurn) throw new Error("Steering turn requires an execution registration");
          await this.options.setSteeringTurn(task.agentSessionId, registrationId, turnId, scopedDeliveryIds);
          task.activeSteeringTurnId = turnId;
          previousSteeringTurn = { turnId, registrationId, restricted: scopedSteering };
        } else if (previousSteeringTurn && this.options.setSteeringTurn) {
          await this.options.setSteeringTurn(task.agentSessionId, previousSteeringTurn.registrationId, previousSteeringTurn.turnId, []);
          previousSteeringTurn = undefined;
        }
        try {
          await this.deliveryConsumption?.recordRunnerHandoff(task, currentTurnInterventions);
          for await (const event of this.failOnFatalEngineError(task, this.engineTurnRunner.executeTurn({
            task,
            agent,
            runner,
            input: {
              prompt: turnInput.prompt,
              imageAttachmentPaths: turnInput.imageAttachmentPaths,
              ...definedFields(turnInput, [
                "inputMaterialParts",
                "inputUuid",
                "runnerInterventionId",
                "runnerInterventionIds",
                "turnOrigin",
                "systemPrompt",
                "claudeSystemPromptBlocks",
                "backendSessionRolloverFrom",
              ]),
            },
          }))) {
            const alreadyPersisted = runner.eventPersistence === "runner"
              && !isUnpersistedPreBootstrapEvent(event);
            if (event.type === "complete") turnCompletedEvent = event;
            if (event.type === "complete" || event.type === "error") {
              terminalEvent = event;
              terminalEventPersistedByRunner = alreadyPersisted;
            }
            turnResponded ||= isTurnResponseEvent(event);
            observeClaudeContextRecoveryEvent(contextRecovery, event);
            await this.observeDeliveryTurn(task, turnReceipt, event);
            await this.engineEventPublisher.publishEngineEvent(task, event, {
              alreadyPersisted,
              backend: runner.engine.backendId,
              isCacheKeepaliveTurn,
            });
            if (event.type === "session") identity.nativeId = task.codexThreadId;
            this.collectClaudeRuntimeTaskFollowup(task, event);
          }
        } catch (err) {
          await task.interruptRequest;
          if (
            task.claudeBackendRolloverReason === "transcript_missing"
            && task.pendingClaudeBackendRolloverFrom !== undefined
          ) {
            task.pendingClaudeBackendRolloverFrom = undefined;
            task.claudeBackendRolloverReason = undefined;
            task.claudeBackendRolloverCycleFrom = undefined;
            task.claudeBackendRolloverAttempts = 0;
          }
          const code = terminalEvent?.type === "error" && "error_code" in terminalEvent
            ? terminalEvent.error_code : undefined;
          const rolloverReason = runner.engine.backendId === "codex" && code === "codex_active_writer"
            ? "auto:codex_active_writer"
            : runner.engine.backendId === "antigravity" && code === "antigravity_conversation_missing"
              ? ANTIGRAVITY_MISSING_REASON : undefined;
          const disposition = await this.engineFailureRecovery.recoverFromExecuteFailure(
            task,
            err,
            currentTurnInterventions,
            { allowAcceptedSuccessor: !rolloverReason },
          );
          if (rolloverReason && (task.persistent === true || rolloverReason === ANTIGRAVITY_MISSING_REASON)
            && task.activeGenerationRollover?.reason !== rolloverReason
            && task.persistentGeneration?.pending?.reason !== rolloverReason
            && task.status === "error") {
            const inputs = currentTurnInterventions.length
              ? currentTurnInterventions
              : [{
                  text: turnInput.originalPrompt ?? task.prompt,
                  user: task.callerInfo?.display_name ?? "User",
                  callerInfo: task.callerInfo,
                  attachmentIds: task.attachmentIds,
                  attachmentPaths: task.attachmentPaths,
                  attachmentBindings: task.attachmentBindings,
                }];
            this.generationReplay.set(task, { reason: rolloverReason, inputs });
          }
          const transition = disposition === "continue_with_accepted_successor"
            ? resolveTurnLoopTransition(task) : undefined;
          const acceptedMidTurnSuccessor = transition?.kind === "continue";
          if (terminalEvent) {
            await recordTerminalEvent(() => !acceptedMidTurnSuccessor && willCompleteGeneration());
          }
          if (transition?.kind === "continue") {
            pending = this.withCarriedDeliveries(task, turnReceipt, transition.interventions);
            continue;
          }
          if (turnInput.generationRollover) {
            await completeGenerationRollover(task, this.options.persistence);
          }
          break;
        }
      await recordTerminalEvent(willCompleteGeneration);
      await this.recordObservedContextUsage(task, contextRecovery);
      const rolloverReason: ClaudeBackendRolloverReason | undefined =
        contextRecovery.promptTooLongMessage !== undefined
          ? "prompt_too_long"
          : contextRecovery.resumeTranscriptMissing
            ? "transcript_missing"
            : undefined;
      if (rolloverReason !== undefined) {
        const previousSessionId = task.pendingClaudeBackendRolloverFrom
          ?? task.codexThreadId;
        const attempts = task.claudeBackendRolloverAttempts ?? 0;
        const canRollover =
          effectiveTaskBackend(task, agent) === "claude"
          && previousSessionId !== undefined
          && attempts < CLAUDE_BACKEND_ROLLOVER_LIMIT
          && !contextRecovery.replayUnsafeEventObserved;
        if (canRollover) {
          const nextAttempts = attempts + 1;
          await this.persistClaudeBackendRollover(
            task,
            claudeBackendRolloverMetadataEntry({
              attempts: nextAttempts,
              phase: "pending",
              reason: rolloverReason,
              previousSessionId,
            }),
            `${previousSessionId}:${nextAttempts}`,
            {
              claudeBackendRolloverAttempts: nextAttempts,
              claudeBackendRolloverReason: rolloverReason,
              claudeBackendRolloverCycleFrom: previousSessionId,
              pendingClaudeBackendRolloverFrom: previousSessionId,
            },
          );
          await this.setClaudeContextUsage(task, undefined);
          turnInput = await this.turnInputBuilder.prepareBackendRolloverTurnInput(
            task,
            agent,
            turnInput,
            previousSessionId,
            rolloverReason,
          );
          pending = turnInput;
          continue;
        }
        const fatalMessage = contextRecovery.promptTooLongMessage
          ?? "이전 Claude 대화 기록 파일이 없고, 새 대화로 이어 가는 것도 이번 주기에 이미 한 번 했습니다.";
        await this.failTurnWithPublishedError(
          task,
          contextRecovery.promptTooLongMessage !== undefined
            ? fatalPromptTooLongEvent(contextRecovery.promptTooLongMessage)
            : {
                type: "error",
                message: fatalMessage,
                fatal: true,
                error_code: CLAUDE_RESUME_TRANSCRIPT_MISSING_ERROR_CODE,
              } as SSEEventPayload,
          fatalMessage,
        );
        break;
      }
      const advancedRollover = advancedClaudeBackendRollover(task, rolloverCycleFromForTurn);
      if (advancedRollover) {
        await this.completeClaudeBackendRolloverCycle(task, ...advancedRollover);
      }
      if (turnInput.generationRollover) {
        await completeGenerationRollover(task, this.options.persistence);
      }
      if (turnCompletedEvent && task.pendingTerminationHint !== "limit_hit" && task.terminationReason !== "limit_hit") {
        await this.decidePersistentTurnEnd(task, turnCompletedEvent, currentTurnInterventions);
      }
      if (
        contextRecovery.preemptiveCompactNeeded
        && !contextRecovery.compactCompleted
      ) {
        await this.compactClaudeContextIfNeeded(task, agent, runner);
      }
      await this.flushClaudeRuntimeTaskFollowups(task);
      let runtimeFollowupReceiptMissing = false;
      for (const intervention of currentTurnInterventions) {
        runtimeFollowupReceiptMissing = this.handleClaudeRuntimeFollowupReceipt(
          task,
          intervention,
          previousAssistantText,
          turnReceipt,
          replayedUnconsumedRuntimeFollowups,
          pendingExactRuntimeFollowupReplays,
        ) || runtimeFollowupReceiptMissing;
      }
      if (runtimeFollowupReceiptMissing) {
        for (const intervention of currentTurnInterventions) {
          if (intervention.source !== CLAUDE_RUNTIME_TASK_FOLLOWUP_SOURCE) {
            // 러너에 넘긴 뒤 큐로 되돌아오는 지시다. 잊힐 때 장부에서 모름으로 정리되도록 표시한다.
            requeueAfterHandoffAttempt(task, intervention);
          }
        }
      }
      await task.interruptRequest;
      if (
        task.status === "running"
        && pendingExactRuntimeFollowupReplays.length > 0
      ) {
        const highPriorityInterventions = dequeueInterventionsInLane(task, "high");
        if (highPriorityInterventions.length > 0) {
          await turnReceipt?.consume(task);
          pending = highPriorityInterventions;
          continue;
        }
      }
      const exactRuntimeFollowupReplay = pendingExactRuntimeFollowupReplays.shift();
      if (exactRuntimeFollowupReplay && task.status === "running") {
        await turnReceipt?.consume(task);
        pending = [exactRuntimeFollowupReplay];
        continue;
      }
      if (wouldCompleteWithoutResponse(task, currentTurnInterventions, turnResponded)) {
        await this.publishSilentTurnError(task);
      }
      const transition = resolveTurnLoopTransition(task);
      if (transition.kind === "awaiting_runtime") {
        await this.publishPendingClaudeRuntimeAfterTurnError(task);
      }
      await this.settleDeliveryTurn(
        task,
        turnReceipt,
        transition,
        endedTurnReceipts,
      );
      if (transition.kind !== "continue") break;
      pending = this.withCarriedDeliveries(task, turnReceipt, transition.interventions);
      } finally {
        if (turnId && registrationId && this.options.setSteeringTurn) {
          if (task.activeSteeringTurnId === turnId) delete task.activeSteeringTurnId;
          await this.options.setSteeringTurn(task.agentSessionId, registrationId, turnId, null)
            .catch(error => this.warnTask(task, error, "Could not clear steering turn"));
          delete task.requiredExecutionTier;
        }
        if (turnReceipt) endedTurnReceipts.push(turnReceipt);
        this.releaseDeliveryTurn(task, turnReceipt);
      }
    }
  }

  private beginDeliveryTurn(
    task: Task,
    interventions: readonly InterventionMessage[],
  ): TaskDeliveryTurnReceipt | undefined {
    if (!this.deliveryConsumption) return undefined;
    const receipt = new TaskDeliveryTurnReceipt(
      this.deliveryConsumption,
      interventions,
      (proof: ClaudeBackgroundConsumptionProof) =>
        this.options.claudeRuntimeTaskFollowup?.retireConsumedProof?.(task, proof),
    );
    task.activeDeliveryTurnReceipt = receipt;
    return receipt;
  }

  private async observeDeliveryTurn(
    task: Task,
    receipt: TaskDeliveryTurnReceipt | undefined,
    event: SSEEventPayload,
  ): Promise<void> {
    await receipt?.observe(task, event);
    if (isTurnStartEvent(event)) resolveTurnStartSignal(task);
  }

  /**
   * A continue turn opens with the deliveries the previous turn could not
   * confirm. The turn was interrupted before any observed event confirmed
   * them, so its body must ride into the next turn's input; otherwise the
   * previous receipt settles it as an admission failure (card #1604).
   */
  private withCarriedDeliveries(
    task: Task,
    receipt: TaskDeliveryTurnReceipt | undefined,
    interventions: InterventionMessage[],
  ): InterventionMessage[] {
    const carried = receipt?.carryUnrecordedDeliveries(task) ?? [];
    return carried.length === 0
      ? interventions
      : prependCarriedDeliveries(carried, interventions);
  }

  private async settleDeliveryTurn(
    task: Task,
    receipt: TaskDeliveryTurnReceipt | undefined,
    transition: TurnLoopTransitionDecision,
    terminalTurnReceipts: TaskDeliveryTurnReceipt[],
  ): Promise<void> {
    if (!receipt) return;
    if (transition.kind === "continue") {
      await receipt.consume(task);
    } else if (task.status === "completed") {
      terminalTurnReceipts.push(receipt);
    }
  }

  private releaseDeliveryTurn(
    task: Task,
    receipt: TaskDeliveryTurnReceipt | undefined,
  ): void {
    if (task.activeDeliveryTurnReceipt === receipt) {
      delete task.activeDeliveryTurnReceipt;
    }
  }

  private async completeClaudeBackendRolloverCycle(
    task: Task,
    previousSessionId: string,
    backendSessionId: string,
  ): Promise<void> {
    await this.persistClaudeBackendRollover(
      task,
      claudeBackendRolloverMetadataEntry({
        attempts: 0,
        phase: "completed",
        reason: task.claudeBackendRolloverReason ?? "prompt_too_long",
        previousSessionId,
        backendSessionId,
      }),
      `${previousSessionId}:${backendSessionId}:completed`,
      {
        claudeBackendRolloverAttempts: 0,
        claudeBackendRolloverReason: undefined,
        claudeBackendRolloverCycleFrom: undefined,
        pendingClaudeBackendRolloverFrom: undefined,
      },
    );
  }

  /** 백엔드 넘김 기록이 ACK된 뒤 task의 넘김 상태를 한 번에 맞춘다. */
  private async persistClaudeBackendRollover(
    task: Task,
    metadataEntry: ReturnType<typeof claudeBackendRolloverMetadataEntry>,
    dedupeSuffix: string,
    state: Pick<
      Task,
      | "claudeBackendRolloverAttempts"
      | "claudeBackendRolloverReason"
      | "claudeBackendRolloverCycleFrom"
      | "pendingClaudeBackendRolloverFrom"
    >,
  ): Promise<void> {
    const metadataEventId = await this.options.persistence.enqueueMetadataEffect(
      task.agentSessionId,
      metadataEntry,
      {
        replaceExistingType: "claude_backend_rollover",
        waitForAck: true,
        semanticDedupeKey: `claude-backend-rollover:${task.agentSessionId}:${dedupeSuffix}`,
        ...registrationFence(task),
      },
    );
    if (metadataEventId !== null) task.lastEventId = metadataEventId;
    task.metadata = withMetadataEntry(task.metadata, metadataEntry);
    Object.assign(task, state);
  }

  private recordObservedContextUsage(
    task: Task,
    observed: ReturnType<typeof createClaudeContextRecoveryObservation>,
  ): Promise<void> {
    return this.setClaudeContextUsage(
      task,
      observed.compactCompleted
        ? undefined
        : observed.latestContextUsage
          ? { ...observed.latestContextUsage, observedAtMs: Date.now() }
          : task.claudeContextUsage,
    );
  }

  /**
   * Single writer for `task.claudeContextUsage`.
   *
   * Persists the observation so a restarted process can restore it before the
   * next pre-turn compaction check (see `hydrateTaskFromEvictedRow`). Equal
   * values return immediately without enqueueing: turns that never observe
   * context usage must not grow the metadata stream.
   */
  private async setClaudeContextUsage(
    task: Task,
    next: ObservedClaudeContextUsage | undefined,
  ): Promise<void> {
    const previous = task.claudeContextUsage;
    if (
      previous?.usedTokens === next?.usedTokens
      && previous?.maxTokens === next?.maxTokens
      && previous?.observedAtMs === next?.observedAtMs
    ) {
      return;
    }
    task.claudeContextUsage = next;
    const metadataEntry = buildClaudeContextUsageMetadataEntry(next ?? null);
    task.metadata = withMetadataEntry(task.metadata, metadataEntry);
    try {
      await this.options.persistence.enqueueMetadataEffect(
        task.agentSessionId,
        metadataEntry,
        { replaceExistingType: "claude_context_usage", ...registrationFence(task) },
      );
    } catch (err) {
      this.warnTask(task, err, "claude context usage metadata persistence failed");
    }
  }

  private async compactClaudeContextIfNeeded(
    task: Task,
    agent: AgentProfile,
    runner: TaskRunnerRuntime,
    incoming?: TaskTurnInput,
  ): Promise<boolean> {
    const incomingTokens = incoming ? estimateClaudeTurnInputTokens({ prompt: incoming.prompt }) : 0;
    if (!shouldPreemptivelyCompact(task.claudeContextUsage, incomingTokens)) return false;
    if (
      effectiveTaskBackend(task, agent) !== "claude"
      || !task.codexThreadId
      || typeof (runner.engine as EnginePort & Partial<SupportsCompact>).compact !== "function"
    ) {
      return false;
    }
    try {
      if (!incoming && this.options.turnAccess) {
        const decision = await this.options.turnAccess(task.agentSessionId);
        this.applyAccountAccess(task, agent, "claude", decision);
      }
      const scope = task.accountScopeByBackend?.claude;
      const restricted = scope && scope.kind !== "all";
      const compactParams = !incoming && !restricted ? undefined : {
        ...this.engineTurnRunner.buildCompactExecuteParams(task, agent, incoming),
        ...(restricted ? { compactAccountScope: scope } : {}),
      };
      const compactedContextUsage = compactParams === undefined
        ? await (runner.engine as EnginePort & SupportsCompact).compact(task.codexThreadId)
        : await (runner.engine as EnginePort & SupportsCompact)
          .compact(task.codexThreadId, compactParams);
      await this.engineEventPublisher.publishEngineEvent(task, {
        type: "compact",
        trigger: "auto_preemptive",
        message: "Claude session compacted (auto_preemptive)",
      } as SSEEventPayload);
      if (compactedContextUsage) {
        const contextUsage = makeContextUsagePayload(
          compactedContextUsage.usedTokens,
          compactedContextUsage.maxTokens,
          { estimated: compactedContextUsage.estimated },
        );
        if (contextUsage) {
          await this.engineEventPublisher.publishEngineEvent(task, contextUsage);
        }
      }
      const compactEventId = await this.options.persistence.waitForSessionAck(task.agentSessionId);
      if (compactEventId !== null) task.lastEventId = compactEventId;
      return true;
    } catch (error) {
      this.warnTask(task, error, "Claude preemptive compact failed; prompt-too-long rollover remains available");
      return false;
    } finally {
      await this.setClaudeContextUsage(task, undefined);
    }
  }

  private async consumeRecoveredRunnerFrames(
    task: Task,
    agent: AgentProfile,
    runner: TaskRunnerRuntime,
    frames: AsyncIterable<import("../runner/frame_protocol.js").RunnerEventFrame>,
    propagateFailure: boolean,
    terminalObservation?: RecoveredRunnerTerminalObservation,
  ): Promise<void> {
    const contextRecovery = createClaudeContextRecoveryObservation();
    const terminalTurnReceipts: TaskDeliveryTurnReceipt[] = [];
    const turnReceipt = this.beginDeliveryTurn(task, []);
    let recoveryFailure: { error: unknown; preparation?: ExecutionPreparationFailure } | undefined;
    let turnReceiptReleased = false;
    try {
      try {
        for await (const event of this.failOnFatalEngineError(
          task,
          this.engineTurnRunner.recoverTurn(task, runner, frames),
        )) {
          observeClaudeContextRecoveryEvent(contextRecovery, event);
          await this.observeDeliveryTurn(task, turnReceipt, event);
          await this.engineEventPublisher.publishEngineEvent(task, event, {
            alreadyPersisted: true,
            backend: runner.engine.backendId,
          });
          this.collectClaudeRuntimeTaskFollowup(task, event);
        }
        await this.recordObservedContextUsage(task, contextRecovery);
        if (
          terminalObservation === undefined
          && contextRecovery.preemptiveCompactNeeded
          && !contextRecovery.compactCompleted
        ) {
          await this.compactClaudeContextIfNeeded(task, agent, runner);
        }
        if (
          contextRecovery.promptTooLongMessage !== undefined
          && task.claudeBackendRolloverCycleFrom !== undefined
        ) {
          await this.failTurnWithPublishedError(
            task,
            fatalPromptTooLongEvent(contextRecovery.promptTooLongMessage),
            contextRecovery.promptTooLongMessage,
          );
          return;
        }
        const advancedRollover =
          advancedClaudeBackendRollover(task, task.claudeBackendRolloverCycleFrom);
        if (advancedRollover) {
          await this.completeClaudeBackendRolloverCycle(task, ...advancedRollover);
        }
        await this.flushClaudeRuntimeTaskFollowups(task);
        await task.interruptRequest;
        if (terminalObservation) {
          this.lifecycleTransition.applyRunnerTerminalFact(
            task,
            terminalObservation.fact,
            terminalObservation.detail,
          );
        }
      } catch (error) {
        const preparationFailure = executionPreparationFailure(error);
        if (preparationFailure?.interventions !== undefined) throw error;
        const disposition = await this.engineFailureRecovery.recoverFromExecuteFailure(task, error);
        if (disposition === "stop_on_error") {
          recoveryFailure = { error, preparation: preparationFailure };
        }
      }
      if (!recoveryFailure) {
        const transition = resolveTurnLoopTransition(task);
        if (transition.kind === "awaiting_runtime") {
          await this.publishPendingClaudeRuntimeAfterTurnError(task);
        } else {
          await this.settleDeliveryTurn(
            task,
            turnReceipt,
            transition,
            terminalTurnReceipts,
          );
          if (transition.kind === "continue") {
            this.releaseDeliveryTurn(task, turnReceipt);
            turnReceiptReleased = true;
            await this.consumeTurnLoop(
              task,
              agent,
              runner,
              transition.interventions,
              terminalTurnReceipts,
            );
          }
        }
      }
    } catch (error) {
      const preparationFailure = executionPreparationFailure(error);
      if (preparationFailure?.interventions !== undefined) {
        // A typed input preparation failure owns its batch. The ordinary
        // engine-failure route may yield to a queued successor and leave this
        // attempt running with no terminal, so it must end as an error here.
        this.clearPrematureUnknownTermination(task);
        await this.engineFailureRecovery.recoverFromOuterExecutionFailure(
          task,
          preparationFailure.detail,
        );
      } else {
        await this.engineFailureRecovery.recoverFromExecuteFailure(task, error);
      }
      recoveryFailure = { error, preparation: preparationFailure };
    } finally {
      if (!turnReceiptReleased) this.releaseDeliveryTurn(task, turnReceipt);
      try {
        const lastAcknowledgedEventId = await runner.dispatcher.waitForSessionAck();
        if (lastAcknowledgedEventId !== null) task.lastEventId = lastAcknowledgedEventId;
      } catch (error) {
        this.warnTask(task, error, "runner recovery ACK drain failed");
      }
      if (task.terminationEventRecorded !== true) task.completedAt = new Date();
      await this._finalize(task, terminalTurnReceipts);
      if (recoveryFailure?.preparation !== undefined) {
        await this.settlePreparationFailure(task, undefined, recoveryFailure.preparation);
      }
    }
    // Startup adoption owns a live child. Its caller must be able to re-check
    // that ownership and replace a dead/unreachable registration. Offline
    // terminal replay intentionally keeps the historical swallow-and-finalize
    // contract because the durable terminal error is the replay result.
    if (recoveryFailure && propagateFailure) throw recoveryFailure.error;
  }

  private async publishSilentTurnError(task: Task): Promise<void> {
    this.options.logger.warn({ sessionId: task.agentSessionId }, "engine turn ended without any response");
    await this.failTurnWithPublishedError(task, {
      type: "error",
      message: SILENT_TURN_MESSAGE,
      error_code: "engine_silent_turn",
      fatal: true,
    } as SSEEventPayload, SILENT_TURN_MESSAGE);
  }

  /** 치명 오류 이벤트를 올리고 ACK까지 반영한 뒤 task를 실패로 확정한다. */
  private async failTurnWithPublishedError(
    task: Task,
    event: SSEEventPayload,
    message: string,
  ): Promise<void> {
    await this.engineEventPublisher.publishEngineEvent(task, event);
    const errorEventId = await this.options.persistence.waitForSessionAck(task.agentSessionId);
    if (errorEventId !== null) task.lastEventId = errorEventId;
    this.engineFailureRecovery.recoverFromSynthesizedFailure(task, message);
  }

  private warnTask(task: Task, err: unknown, message: string): void {
    this.options.logger.warn({ err, sessionId: task.agentSessionId }, message);
  }

  private async publishPendingClaudeRuntimeAfterTurnError(task: Task): Promise<void> {
    const failedTasks = failBlockingClaudeRuntimeWork(
      task,
      CLAUDE_RUNTIME_PENDING_AFTER_TURN_MESSAGE,
    );
    const message = `${CLAUDE_RUNTIME_PENDING_AFTER_TURN_MESSAGE} Pending task(s): ${failedTasks
      .map((runtimeTask) => runtimeTask.taskId)
      .join(", ") || "unknown"}.`;
    await this.engineEventPublisher.publishEngineEvent(task, {
      type: "error",
      message,
      error_code: "claude_runtime_pending_after_turn",
      fatal: true,
      recoverable: true,
      recovery_hint: "Send another message to resume this session in a fresh turn.",
    } as SSEEventPayload);
    this.engineFailureRecovery.recoverFromSynthesizedFailure(task, message);
  }

  private collectClaudeRuntimeTaskFollowup(task: Task, event: SSEEventPayload): void {
    if (!this.options.claudeRuntimeTaskFollowup) return;
    try {
      this.options.claudeRuntimeTaskFollowup.collect(task, event);
    } catch (err) {
      this.warnTask(task, err, "Claude runtime task follow-up collection failed");
    }
  }

  private async flushClaudeRuntimeTaskFollowups(task: Task): Promise<void> {
    if (!this.options.claudeRuntimeTaskFollowup) return;
    try {
      await this.options.claudeRuntimeTaskFollowup.flush(task);
    } catch (err) {
      this.warnTask(task, err, "Claude runtime task follow-up flush failed");
      await this.publishClaudeRuntimeFollowupEnqueueFailed(task, err);
    }
  }

  private handleClaudeRuntimeFollowupReceipt(
    task: Task,
    intervention: InterventionMessage | undefined,
    previousAssistantText: string,
    receipt: TaskDeliveryTurnReceipt | undefined,
    replayedInExecution: Set<string | InterventionMessage>,
    pendingExactReplays: InterventionMessage[],
  ): boolean {
    if (intervention?.source !== CLAUDE_RUNTIME_TASK_FOLLOWUP_SOURCE) return false;
    if (!receipt) return false;
    const nextAssistantText = normalizeAssistantText(task.lastAssistantText);
    const reason = resolveFollowupStallReason(previousAssistantText, nextAssistantText);
    const consumptionReceiptObserved =
      receipt.hasConsumptionReceipt(intervention);
    if (consumptionReceiptObserved) {
      if (!reason) return false;
      this.options.logger.info(
        {
          sessionId: task.agentSessionId,
          deliveryId: intervention.deliveryId,
          followupKey: intervention.followupKey,
          reason,
          consumptionReceiptObserved,
        },
        "Claude runtime task follow-up ended without a new response after consumption",
      );
      return false;
    }

    const replayKey = intervention.deliveryId ?? intervention;
    const alreadyReplayed = replayedInExecution.has(replayKey);
    const details = {
      sessionId: task.agentSessionId,
      deliveryId: intervention.deliveryId,
      followupKey: intervention.followupKey,
      reason: reason ?? "missing_consumption_receipt",
      consumptionReceiptObserved,
      alreadyReplayed,
    };
    if (!alreadyReplayed) {
      replayedInExecution.add(replayKey);
      pendingExactReplays.push(intervention);
      this.options.logger.warn(
        details,
        "Claude runtime task follow-up had no consumption receipt; replaying the same delivery once",
      );
      return true;
    }
    this.options.logger.warn(
      details,
      "Claude runtime task follow-up still had no consumption receipt after exact replay; original delivery remains replayable",
    );
    return true;
  }

  private async publishClaudeRuntimeFollowupEnqueueFailed(
    task: Task,
    err: unknown,
  ): Promise<void> {
    await this.engineEventPublisher.publishEngineEvent(task, {
      type: "error",
      message:
        `Background task follow-up could not be queued automatically: ${formatErrorMessage(err)}. ` +
        "The pending follow-up was kept for a later retry.",
      error_code: "claude_runtime_followup_enqueue_failed",
      fatal: false,
      recoverable: true,
      recovery_hint:
        "Send another message to resume this session if the automatic follow-up does not appear.",
    } as SSEEventPayload);
  }

  /**
   * 종료 처리: final-state persistence + engine cleanup + delegated completion notification.
   */
  /**
   * Attaching a runner and recording what kind of runner it is are one act.
   *
   * When they were separate, an offline replay could leave the flag set behind
   * it, and the next live turn would inherit it — silently disabling Claude
   * background retention for a runner that really did own live work.
   */
  private attachRunner(
    task: Task,
    runner: TaskRunnerRuntime,
    offlineReplay = false,
  ): void {
    task.runner = runner;
    task.runnerIsOfflineReplay = offlineReplay;
  }

  /**
   * 엔진이 치명 오류로 죽었는데 그 오류를 받을 포어그라운드가 없을 때(분리 이벤트)
   * 오류 종료 사건을 올린다. 턴 출력을 읽는 실행이 서 있으면 그 읽기를 오류로 끝내
   * 보통 종료 길에 맡기고, 없으면 여기서 곧바로 종료한다.
   */
  async terminateAfterFatalEngineError(task: Task, message: string): Promise<boolean> {
    if (!isActiveTaskStatus(task.status)) return false;
    // 턴 출력을 읽는 실행이 서 있으면 그 읽기를 오류로 끝낸다. 포어그라운드가 없는
    // 러너에서는 실행의 종료 길이 스스로 열리지 않는다(이어받은 실행 포함). 보통
    // 종료 길이 이 오류를 받아 오류 종료 사건을 한 번 올린다.
    const inFlight = this.fatalEngineErrorFailers.get(task);
    if (inFlight) {
      inFlight.fail(new Error(message));
      return true;
    }
    // 잇기 거절로 멈춰 둔 실행은 읽기 장치가 서 있지 않다. 읽기를 오류로 끝낼 길이 없으므로 멈춤
    // 기록을 지우고 보통 치명 오류와 같은 길(완료 정산 포함)로 종료한다. 종료가 러너를 놓으면서
    // 붙잡아 둔 프레임 통로도 함께 닫힌다.
    if (this.suspendedRecoveredExecutions.delete(task)) {
      await this.terminateWithFatalEngineError(task, message);
      return true;
    }
    // 읽기는 끝났는데 실행이 아직 끝맺는 중이면 오류를 버리지 않고 쥐어 둔다. 실행이 끝났는데
    // 활성이면 종료를 잇고, 다음 읽기가 서면 그 읽기가 이 오류로 끝난다.
    const endedExecution = this.fatalReadEnded.get(task);
    if (endedExecution !== undefined && task.executionPromise === endedExecution) {
      this.options.logger.warn(
        { sessionId: task.agentSessionId, message },
        "fatal engine error arrived after the turn output ended; holding it until the execution settles",
      );
      this.lateFatalEngineErrors.set(task, { message, execution: endedExecution });
      return true;
    }
    if (
      task.executionPromise !== undefined
      || task.runner?.dispatcher.hasActiveExecution?.() === true
    ) return false;
    await this.terminateWithFatalEngineError(task, message);
    return true;
  }

  private async terminateWithFatalEngineError(task: Task, message: string): Promise<void> {
    this.engineFailureRecovery.recoverFromSynthesizedFailure(task, message);
    task.completedAt = new Date();
    await this._finalize(task);
  }

  /** 실행이 끝맺은 뒤에도 task가 활성이면, 읽기가 끝난 뒤 온 치명 오류로 종료를 잇는다. */
  private settleLateFatalEngineError(task: Task, execution: Promise<void>): void {
    const held = this.lateFatalEngineErrors.get(task);
    if (held === undefined || held.execution !== execution) return;
    this.lateFatalEngineErrors.delete(task);
    if (!isActiveTaskStatus(task.status)) return;
    void this.terminateWithFatalEngineError(task, held.message).catch((error: unknown) => {
      this.warnTask(task, error, "late fatal engine error termination failed");
    });
  }

  /**
   * 턴 출력 읽기를 치명 오류로 끝낼 수 있게 감싼다. 기다리는 `next()`가 오류로
   * 풀리면 읽기는 보통 실패와 똑같이 던진다. 원 스트림의 닫기는 기다리지 않는다
   * (스트림이 아직 다음 항목을 기다리는 중이라 닫기가 그 뒤에 서기 때문이다).
   *
   * 오류 신호는 지금 기다리는 `next()` 하나만 깨운다. 오래 사는 약속에 사건마다
   * 반응을 걸지 않으므로 턴이 길어도 사건이 메모리에 쌓이지 않는다.
   */
  private failOnFatalEngineError<T>(
    task: Task,
    source: AsyncIterable<T>,
  ): AsyncIterable<T> {
    const failers = this.fatalEngineErrorFailers;
    const readEnded = this.fatalReadEnded;
    const lateErrors = this.lateFatalEngineErrors;
    return {
      [Symbol.asyncIterator](): AsyncIterator<T> {
        const iterator = source[Symbol.asyncIterator]();
        readEnded.delete(task);
        // 같은 실행에서 앞 읽기가 끝난 뒤 쥐어 둔 오류가 있으면 이 읽기가 그 오류로 끝난다. 다른
        // 실행에서 쥔 오류는 이 읽기와 무관하므로 쓰지 않고 버린다.
        const held = lateErrors.get(task);
        if (held !== undefined) lateErrors.delete(task);
        let failure: Error | undefined = held !== undefined && held.execution === task.executionPromise
          ? new Error(held.message)
          : undefined;
        let wake: ((error: Error) => void) | undefined;
        const signal = {
          fail(error: Error): void {
            failure ??= error;
            wake?.(failure);
          },
          get waiters(): number {
            return wake ? 1 : 0;
          },
        };
        failers.set(task, signal);
        const release = (): void => {
          if (failers.get(task) === signal) failers.delete(task);
        };
        return {
          async next(): Promise<IteratorResult<T>> {
            try {
              if (failure) throw failure;
              const pending = iterator.next();
              pending.catch(() => undefined);
              const result = await new Promise<IteratorResult<T>>((resolve, reject) => {
                wake = reject;
                pending.then(resolve, reject);
              });
              wake = undefined;
              if (result.done) {
                // done을 받고 깨어나기 전에 온 오류는 이 읽기의 끝맺음을 오류로 만든다.
                if (failure) throw failure;
                release();
                if (task.executionPromise !== undefined) {
                  readEnded.set(task, task.executionPromise);
                }
              }
              return result;
            } catch (err) {
              wake = undefined;
              release();
              void Promise.resolve(iterator.return?.()).catch(() => undefined);
              throw err;
            }
          },
          async return(value?: unknown): Promise<IteratorResult<T>> {
            release();
            await iterator.return?.(value);
            return { done: true, value: undefined as never };
          },
        };
      },
    };
  }

  private async _finalize(
    task: Task,
    receipts: readonly TaskDeliveryTurnReceipt[] = [],
  ): Promise<void> {
    // 일반 세션의 다음 모델 pending은 terminal 저장보다 먼저 내구 기록되어야
    // 재개 뒤 첫 실행이 새 세대로 시작한다. 저장에 실패하면 기존 종료로 둔다.
    const replay = this.generationReplay.get(task);
    const fallbackPrepared = !replay && await this.prepareSessionModelFallback(task);
    this.generationReplay.delete(task);
    const lastReceipt = receipts.at(-1);
    const webhookOwnsRetry = lastReceipt?.hasOnlyUnstartedWebhooks() ?? false;
    const refusedWebhookIds = lastReceipt?.refusedWebhookDeliveryIds() ?? [];
    await this.executorFinalizer.finalize(
      task,
      async () => {
        // Enqueue generation replay first so the next turn owns those receipts.
        if (replay) await this.recoverFailedTurn(task, replay.reason, replay.inputs);
        const retained: InterventionMessage[] = [];
        for (const receipt of new Set(receipts)) retained.push(...await receipt.settleEndedTurn(task));
        if (retained.length === 0) {
          this.localWebhookRefusals.delete(task);
        } else {
          const prior = this.localWebhookRefusals.get(task);
          const repeated = prior && retained.some(message =>
            prior.messages.some(refused => matchesIntervention(message, refused)));
          this.localWebhookRefusals.set(task, { count: repeated ? prior.count + 1 : 1, messages: retained });
        }
      },
      webhookOwnsRetry
        ? async (terminalApplied) => terminalApplied
        : fallbackPrepared
          ? async (terminalApplied) => this.finishSessionModelFallback(task, terminalApplied)
          : undefined,
      webhookOwnsRetry,
      refusedWebhookIds,
    );
    await this.decidePersistentLimitHit(task, webhookOwnsRetry);
  }

  private async prepareSessionModelFallback(task: Task): Promise<boolean> {
    const runtime = this.options.sessionModelFallbackRuntime;
    if (!runtime || task.persistent === true) return false;
    const pending = task.persistentGeneration?.pending;
    if (pending?.reason === SESSION_MODEL_FALLBACK_REASON) {
      if (task.activeGenerationRollover?.reason !== SESSION_MODEL_FALLBACK_REASON
        || task.modelPreset !== pending.targetModelPreset) {
        await this.cancelSessionModelFallback(task);
        return false;
      }
      return true;
    }
    try {
      const target = await runtime.chooseTarget(task);
      if (target === null) return false;
      await runtime.persistentSessions.requestSessionModelFallbackRollover(
        task.agentSessionId,
        target,
      );
      return true;
    } catch (err) {
      this.warnTask(task, err, "session model fallback pending save failed");
      return false;
    }
  }

  /**
   * Terminal 저장과 runner 해제 뒤에 이어가기 재개를 예약한다. 예약에 성공하면
   * 이번 실행의 완료 통지만 건너뛰고, 실패하거나 terminal event id가 없으면
   * pending을 취소하고 기존 완료 통지를 유지한다.
   */
  private async finishSessionModelFallback(
    task: Task,
    terminalTransitionApplied: boolean,
  ): Promise<boolean> {
    const runtime = this.options.sessionModelFallbackRuntime;
    const pending = task.persistentGeneration?.pending;
    if (!runtime || pending?.reason !== SESSION_MODEL_FALLBACK_REASON) return false;
    const terminalEventId = task.terminalEventId;
    if (!terminalTransitionApplied || terminalEventId === undefined) {
      await this.cancelSessionModelFallback(task);
      return false;
    }
    try {
      const now = new Date();
      await runtime.scheduleService.scheduleResumeAfterLimit(
        task.agentSessionId,
        terminalEventId,
        now,
        now,
        SESSION_MODEL_FALLBACK_RESUME_PROMPT,
      );
      return true;
    } catch (err) {
      this.warnTask(task, err, "session model fallback resume schedule failed");
      await this.cancelSessionModelFallback(task);
      return false;
    }
  }

  private async cancelSessionModelFallback(task: Task): Promise<void> {
    try {
      await this.options.sessionModelFallbackRuntime?.persistentSessions
        .cancelPendingGenerationRollover(task.agentSessionId);
    } catch (err) {
      this.warnTask(task, err, "session model fallback pending cancel failed");
    }
  }

}

/** 시동 장벽을 task에 세운다. 거절이 처리기 없이 새지 않게 처리됨으로 표시한다. */
function holdActivation(task: Task, activation: ExecutionActivation | undefined): void {
  if (!activation) return;
  task.executionActivation = activation;
  void activation.promise.catch(() => undefined);
}

function releaseActivationSlot(task: Task, activation: ExecutionActivation | undefined): void {
  if (activation && task.executionActivation === activation) {
    task.executionActivation = undefined;
  }
}

function concurrentExecutionError(task: Task): Error {
  return new Error(
    `Task ${task.agentSessionId} already has a runner — concurrent execute not supported`,
  );
}

function withMetadataEntry(
  metadata: Task["metadata"],
  entry: Record<string, unknown>,
): NonNullable<Task["metadata"]> {
  return [...(metadata ?? []).filter((item) => item.type !== entry.type), entry];
}

function registrationFence(task: Task): { registrationId?: string } {
  return task.executionRegistration
    ? { registrationId: task.executionRegistration.registrationId }
    : {};
}

/** 값이 있는 칸만 옮긴다. `undefined`인 칸은 속성 자체를 만들지 않는다. */
function definedFields<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): Partial<Pick<T, K>> {
  const picked: Partial<Pick<T, K>> = {};
  for (const key of keys) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
}


function generationRolloverRequest(
  modelPreset: string,
  reasoningEffort: string | null | undefined,
  rule: ReturnType<typeof decidePersistentGeneration>["rule"],
) {
  return {
    modelPreset,
    ...(reasoningEffort ? { reasoningEffort: reasoningEffort as ReasoningEffort } : {}),
    reason: `auto:${rule}`,
  };
}

/** 백엔드 넘김 주기가 새 대화로 넘어가 끝낼 수 있으면 [앞 대화, 새 대화]다. */
function advancedClaudeBackendRollover(
  task: Task,
  cycleFrom: string | undefined,
): [string, string] | undefined {
  return cycleFrom !== undefined
    && task.status === "running"
    && task.pendingClaudeBackendRolloverFrom === undefined
    && task.codexThreadId !== undefined
    && task.codexThreadId !== cycleFrom
    ? [cycleFrom, task.codexThreadId]
    : undefined;
}

function hasUnappliedOrNonArrivalPendingGeneration(task: Task): boolean {
  const pending = task.persistentGeneration?.pending;
  if (!pending) return false;
  if (pending.applyingFrom === undefined) return true;
  return !pending.reason.startsWith("auto:arrival.");
}

function persistentSelectionForTarget(
  task: Task,
  targetPreset: string,
  fallbackModelsDefault: readonly PersistentModelSelection[],
) {
  const settings = readStoredPersistentSettings(task.metadata, fallbackModelsDefault);
  if (settings?.default_model?.model_preset === targetPreset) return settings.default_model;
  return settings?.fallback_models.find((selection) => selection.model_preset === targetPreset);
}

const PROFILE_WORKSPACE_UNAVAILABLE = "PROFILE_WORKSPACE_UNAVAILABLE";

class ProfileWorkspaceUnavailableError extends Error {
  readonly code: string = PROFILE_WORKSPACE_UNAVAILABLE;
}

/**
 * A preparation failure that owns the input it could not turn into SDK input.
 *
 * `interventions` is present only for a turn input assembly failure: those
 * messages were dequeued but never reached the SDK, so they must close as
 * uncertain rather than stay queued for a later replay.
 */
interface ExecutionPreparationFailure {
  detail: string;
  interventions?: readonly InterventionMessage[];
}

/** Preparation failures that repeat identically on every retry. */
function executionPreparationFailure(
  error: unknown,
): ExecutionPreparationFailure | undefined {
  const isolationFailure = isolationPreparationFailureDetail(error);
  if (isolationFailure !== undefined) return { detail: isolationFailure };
  if (error instanceof ProfileWorkspaceUnavailableError) {
    return { detail: `${PROFILE_WORKSPACE_UNAVAILABLE}: ${error.message}` };
  }
  if (error instanceof TurnInputPreparationError) {
    return { detail: error.message, interventions: error.interventions };
  }
  return undefined;
}

/**
 * 새 실행이 그 등록으로 서면 앞 턴의 종료가 거절되며 남긴 표시를 지운다(카드 #1266).
 * 보유 러너는 다음 턴을 같은 등록으로 돌리므로, 지우지 않으면 다음 훑기가 새 턴을 돌리는
 * 그 등록을 은퇴시킨다. 다른 등록의 표시는 그 등록의 은퇴를 위해 남긴다.
 */
function clearRejectedTerminalMark(task: Task, registrationId: string): void {
  if (task.rejectedTerminationRegistrationId === registrationId) {
    task.rejectedTerminationRegistrationId = undefined;
  }
}

/**
 * 이 보유 러너가 다시 쓸 수 없는 상태인지. 러너 프로세스 디스패처의 초기화는
 * 생성자에서 한 번뿐이라 거절된 뒤에는 어떤 명령도 받지 못한다. 그런 러너를
 * 재사용하면 다음 재개가 같은 거절을 다시 받는다(카드 #1380). 프로세스 러너가
 * 아닌 디스패처에는 이 메서드가 없다.
 */
function dispatcherInitializationFailed(
  dispatcher: TaskRunnerRuntime["dispatcher"],
): boolean {
  return (dispatcher as { initializationFailed?(): boolean })
    .initializationFailed?.() === true;
}

function keepaliveResultFor(
  completeEvent: SSEEventPayload,
  interventions: readonly InterventionMessage[],
): { input_tokens: number; cached_input_tokens: number; cache_hit: boolean } | undefined {
  if (!interventions.some(isCacheKeepaliveInput)) {
    return undefined;
  }
  const firstCall = (completeEvent as { first_call?: unknown }).first_call;
  if (typeof firstCall !== "object" || firstCall === null || Array.isArray(firstCall)) {
    return undefined;
  }
  const usage = firstCall as Record<string, unknown>;
  if (typeof usage.input_tokens !== "number" || typeof usage.cached_input_tokens !== "number") {
    return undefined;
  }
  return {
    input_tokens: usage.input_tokens,
    cached_input_tokens: usage.cached_input_tokens,
    cache_hit: usage.cached_input_tokens > 0,
  };
}

/** 외부 검증용 — task가 종료 상태인지. */
export function isTerminalStatus(status: TaskStatus): boolean {
  return isTerminalTaskStatus(status);
}

function normalizeAssistantText(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function resolveFollowupStallReason(
  previousAssistantText: string,
  nextAssistantText: string,
): "empty_response" | "repeated_response" | null {
  if (!nextAssistantText) return "empty_response";
  if (previousAssistantText && nextAssistantText === previousAssistantText) {
    return "repeated_response";
  }
  return null;
}

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
