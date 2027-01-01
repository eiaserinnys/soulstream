/**
 * Task 모델 — Codex 전담 흐름 (Phase B-3 기본 + B-4 resume/intervention).
 *
 * Python `service/task_models.py::Task` 정본을 *참조*하되 *코드 복사 아님*
 * (4차 캐시 §7.3 시그니처 동등 의무 없음, atom d7a1ad86 정본 둘 안티패턴 회피).
 *
 * 본 PR에서 *사용*하지 않는 Python 필드는 의도적 미포함:
 *   - _deliver_input_response (TS는 EnginePort 선택 capability로 처리)
 *   - pending_folder_id (folder 배정은 B-4 후속 PR-B 범위)
 *
 * B-4 추가 필드 (분석 캐시 `20260517-1410-codex-ts-folder-resume-intervene.md` §D):
 *   - interventionQueue: 세션 대화 창구가 받아들인 메시지를 전달 완료까지 보존하는 큐.
 */


import type {
  CallerInfo as WireCallerInfo,
  ClaudeRuntimeTaskStatus,
  SessionLifecycleStatus,
  ContextItem,
} from "@soulstream/wire-schema";
import type { ReviewState } from "@soulstream/wire-schema/session-review";
import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import type { SessionBindingWarning } from "@soulstream/page-model";
import type {
  BackendId,
  ClaudePermissionMode,
  QueuedToolApprovalDecision,
  ReasoningEffort,
} from "../engine/protocol.js";
import type { SessionCostBase } from "../engine/session_cost.js";
import type { ExecutionSecurityDecision } from "../security/session_isolation_contract.js";
import type { ClaudeBackendRolloverReason } from "./claude_context_recovery.js";
import type { DeliveryIntent } from "@soulstream/wire-schema/session-delivery";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { NodeBarrierKind } from "./state/node_barrier_machine.js";
import type { TaskRunnerRuntime } from "../runner/task_runner_runtime.js";
import type { TurnStartSignal } from "./task_turn_start_signal.js";
import type {
  ExecutionRegistration,
  RunnerTerminalFact,
} from "./execution_registration.js";

/** task lifecycle 상태. Python `TaskStatus` enum과 값 일치 (DB sessions.status 컬럼 정본). */
export type TaskStatus = SessionLifecycleStatus;

export const TASK_STATUSES = [
  "initializing",
  "running",
  "completed",
  "error",
  "interrupted",
] as const satisfies readonly TaskStatus[];

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && TASK_STATUSES.includes(value as TaskStatus);
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === "completed" || status === "error" || status === "interrupted";
}

export function isActiveTaskStatus(status: TaskStatus): boolean {
  return status === "initializing" || status === "running";
}

export interface PersistentGenerationFirstCall {
  generation: number;
  inputTokens: number;
  cachedInputTokens: number;
  modelPreset: string;
  model: string;
  measuredAt: string;
  contextReset?: boolean;
}

export interface PersistentGenerationBootstrap {
  generation: number;
  backendSessionId: string | null;
  modelPreset: string;
  model: string;
  contextReset: boolean;
  status: "collecting" | "complete" | "unavailable";
  firstCall: { inputTokens: number; cachedInputTokens: number } | null;
  firstTurnContextTokens: number | null;
  initInputTokens: number | null;
  initCachedTokens: number | null;
  initOutputTokens: number | null;
  initReasoningTokens: number | null;
  modelCallCount: number | null;
  growthTokens: number | null;
  growthSamples: number | null;
  startedAt: string;
  completedAt: string | null;
  sourceCompleteEventId: number | null;
  priceVersion: string | null;
}

export interface PersistentGenerationPending {
  number: number;
  reason: string;
  requestedAt: string;
  targetModelPreset: string;
  targetReasoningEffort?: ReasoningEffort;
  targetNodeId?: string;
  resetContext?: boolean;
  keepInstructions?: boolean;
  applyingFrom?: string;
  previousModelPreset?: string | null;
  previousBackend?: string;
}

export interface PersistentGenerationState {
  number: number;
  backendSessionId?: string;
  startedAt?: string;
  firstCall?: PersistentGenerationFirstCall;
  bootstrap?: PersistentGenerationBootstrap;
  pending?: PersistentGenerationPending;
}

export interface ActiveGenerationRollover {
  number: number;
  reason: string;
  requestedAt: string;
  fromBackendSessionId: string;
  resetContext?: boolean;
  keepInstructions?: boolean;
  previousModelPreset?: string | null;
  previousBackend?: string;
  firstCompleteObserved?: boolean;
  firstCall?: {
    inputTokens: number;
    cachedInputTokens: number;
  };
}

export interface PersistentGenerationRolloverFailure {
  number: number;
  requestedAt: string;
  targetModelPreset: string;
  reason: "target_model_preset_unavailable";
  failedAt: string;
}

export type SessionCreationWarning = SessionBindingWarning;

export type TerminationReason =
  | "completed_ok"
  | "killed"
  | "limit_hit"
  | "auth_required"
  | "error_aborted"
  | "unknown";

export const TERMINATION_REASONS = [
  "completed_ok",
  "killed",
  "limit_hit",
  "auth_required",
  "error_aborted",
  "unknown",
] as const satisfies readonly TerminationReason[];

export function isTerminationReason(value: unknown): value is TerminationReason {
  return typeof value === "string"
    && TERMINATION_REASONS.includes(value as TerminationReason);
}

export function terminalTaskStatusForReason(reason: TerminationReason): TaskStatus {
  if (reason === "completed_ok") return "completed";
  if (reason === "killed") return "interrupted";
  return "error";
}

export type PendingTerminationHint = Exclude<
  TerminationReason,
  "completed_ok" | "unknown"
>;

/** Single in-memory barrier for one execution startup. */
export interface ExecutionActivation {
  promise: Promise<void>;
  resolve(): void;
  /**
   * `skipFailureCompensation` keeps the running transition's compensation from
   * restoring the previous terminal snapshot. A deterministic preparation
   * failure must leave the execution's own error terminal in place instead.
   */
  reject(
    error: unknown,
    options?: { skipFailureCompensation?: boolean },
  ): void | Promise<void>;
  /** `compensate` receives the admission failure so the restore can record what failed. */
  setFailureCompensation?(compensate: (error: unknown) => Promise<void>): void;
  hasFailureCompensation?(): boolean;
  /** Intervention that opened this admission, when it came from a resume. */
  admissionMessage?: InterventionMessage;
  queuedTerminalResume?: boolean;
}

/** Exact process-runner close owner shared by recovery and foreground admission. */
export interface RunnerReleaseClaim {
  runner: TaskRunnerRuntime;
  registrationId: string;
  completion: Promise<void>;
  resolve(): void;
}

export function createExecutionActivation(): ExecutionActivation {
  let resolvePromise!: () => void;
  let rejectPromise!: (error: unknown) => void;
  let state: "pending" | "resolved" | "rejecting" | "rejected" = "pending";
  let failureCompensation: ((error: unknown) => Promise<void>) | undefined;
  let rejectionSettlement: Promise<void> | undefined;
  const promise = new Promise<void>((resolveActivation, rejectActivation) => {
    resolvePromise = resolveActivation;
    rejectPromise = rejectActivation;
  });
  return {
    promise,
    resolve: () => {
      if (state !== "pending") return;
      state = "resolved";
      failureCompensation = undefined;
      resolvePromise();
    },
    reject: (error: unknown, options) => {
      if (state !== "pending") return rejectionSettlement;
      state = "rejecting";
      const compensate = options?.skipFailureCompensation
        ? undefined
        : failureCompensation;
      failureCompensation = undefined;
      rejectionSettlement = (async () => {
        let rejection = error;
        if (compensate) {
          try {
            await compensate(error);
          } catch (compensationError) {
            rejection = new AggregateError(
              [error, compensationError],
              "execution admission failed and running transition compensation failed",
            );
          }
        }
        state = "rejected";
        rejectPromise(rejection);
      })();
      return rejectionSettlement;
    },
    setFailureCompensation: (compensate) => {
      if (state !== "pending") {
        throw new Error("execution activation already settled");
      }
      failureCompensation = compensate;
    },
    hasFailureCompensation: () => failureCompensation !== undefined,
  };
}

/**
 * 진행 중인 대화에 들어오는 메시지. 세션 생성·재개와 동등한 대화 진입점이며,
 * claude `task_manager.py:603-608`의 message dict와 *키 동등*이다.
 */
export interface InterventionMessage {
  text: string;
  user: string;
  conversationText?: string;
  callerInfo?: CallerInfo;
  attachmentPaths?: string[];
  attachmentIds?: string[];
  attachmentBindings?: AttachmentPathBinding[];
  /** Durable scheduler marker copied into intervention_sent/user_message payloads. */
  purpose?: "cache_keepalive";
  /**
   * Internal runtime metadata. It is consumed by TaskExecutor follow-up guards and
   * intentionally not copied into intervention_sent/user_message payloads.
   */
  source?: string;
  rateLimitType?: string;
  resetsAt?: string;
  deliveryId?: string;
  deliveryIntent?: DeliveryIntent;
  completionId?: string;
  relationKey?: string;
  producerTerminalRevision?: string;
  parentDeliveryId?: string;
  callerTurnId?: string;
  deliveryCreatedAt?: string;
  deliveryAttemptToken?: string;
  followupAttempt?: number;
  followupKey?: string;
  /** Runtime task ids used to refresh a replayed follow-up from rehydrated Claude state. */
  followupTaskIds?: string[];
  /**
   * Exact durable payload identity admitted by the delivery ledger.
   *
   * Once a delivery id exists, retries and delayed follow-ups must carry this
   * read-back value instead of deriving another payload from display text.
   * Internal only; never copied into public wire events.
   */
  storedDeliveryPayload?: Record<string, unknown>;
  storedDeliveryPayloadHash?: string;
  /** Runner SQLite inbox identity. Internal only; never copied into public wire events. */
  runnerInterventionId?: string;
  /**
   * Phase A context 정본 (Y-10, atom d7a1ad86 정본 둘 안티패턴 차단):
   * intervention_sent 통합 후 wire에 박는 context_items 정본과 정합.
   */
  context?: ContextItem[];
}

export interface ActiveDeliveryTurnReceipt {
  register(intervention: InterventionMessage): Promise<void>;
}

export type CallerInfo = { [K in keyof WireCallerInfo as K extends "source" ? never : K]: WireCallerInfo[K] } & { source?: string | null };

export interface LastMessage {
  type: "user_message" | "assistant_message";
  preview: string;
  timestamp: string;
}

export type SessionType = "claude" | "llm";

export type ClaudeRuntimeSessionState = "idle" | "running" | "requires_action";

export interface ClaudeRuntimeTaskState {
  taskId: string;
  status: ClaudeRuntimeTaskStatus;
  updatedAt: number;
  sessionId?: string;
  toolUseId?: string;
  description?: string;
  taskType?: string;
  workflowName?: string;
  subject?: string;
  teammateName?: string;
  teamName?: string;
  prompt?: string;
  skipTranscript?: boolean;
  outputFile?: string;
  summary?: string;
  usage?: Record<string, unknown>;
  lastToolName?: string;
  error?: string;
  closeReason?: string;
  isBackgrounded?: boolean;
  endTime?: number;
  totalPausedMs?: number;
}

export interface ClaudeRuntimeModeState {
  active: boolean;
  updatedAt: number;
  source?: "hook" | "tool_use";
  toolUseId?: string;
  toolName?: string;
  worktreeName?: string;
  worktreePath?: string;
  worktreeAction?: string;
}

export interface ClaudeRuntimeNotificationState {
  notificationId: string;
  source: "hook" | "system" | "tool_use";
  message: string;
  updatedAt: number;
  title?: string;
  notificationType?: string;
  key?: string;
  priority?: string;
  sessionId?: string;
  toolUseId?: string;
}

export interface ClaudeRuntimeRemoteTriggerState {
  triggerId: string;
  source: "message_origin" | "tool_use";
  updatedAt: number;
  sessionId?: string;
  toolUseId?: string;
  originKind?: string;
  originFrom?: string;
  originName?: string;
  originServer?: string;
  priority?: string;
  prompt?: string;
  triggerType?: string;
  payload?: Record<string, unknown>;
}

export interface ClaudeRuntimeTranscriptMirrorState {
  updatedAt: number;
  errorCount: number;
  lastError?: string;
  mirrorId?: string;
  sessionId?: string;
  projectKey?: string;
  transcriptSessionId?: string;
  subpath?: string;
}

/**
 * Claude Agent SDK runtime state. SDK task ids live only under claudeRuntime.
 */
export interface ClaudeRuntimeState {
  sessionState?: ClaudeRuntimeSessionState;
  sessionId?: string;
  updatedAt: number;
  tasks: Record<string, ClaudeRuntimeTaskState>;
  notifications?: Record<string, ClaudeRuntimeNotificationState>;
  remoteTriggers?: Record<string, ClaudeRuntimeRemoteTriggerState>;
  transcriptMirror?: ClaudeRuntimeTranscriptMirrorState;
  planMode?: ClaudeRuntimeModeState;
  worktreeMode?: ClaudeRuntimeModeState;
}

/**
 * Latest Claude context window telemetry, observed from a turn's context_usage event.
 *
 * Persisted in session metadata so a restarted process can re-evaluate preemptive
 * compaction before the next turn instead of forgetting the last observation.
 */
export interface ObservedClaudeContextUsage {
  usedTokens: number;
  maxTokens: number;
  observedAtMs?: number;
}

/**
 * Task — Codex 세션 1개의 런타임 상태.
 *
 * 단일 turn 모델 (Codex 단일턴, B-3 범위) — 멀티턴은 B-4 검토.
 *
 * 영속화 책임: TaskManager가 persistence host로 *불변 필드* (agentSessionId,
 * nodeId, profileId, callerSessionId)를 등록한다. 이벤트에 결합된 가변 필드는
 * event ingress effect로, 이벤트 없는 mutation은 명시 host operation으로 갱신한다.
 */
export interface Task {
  accountScopeByBackend?: import("../security/host_access.js").BackendScopes;
  explicitTools?: string[];
  summaryRun?: boolean;
  agentSessionId: string;
  prompt: string;
  status: TaskStatus;
  /** Orthogonal user review axis. Old in-memory test fixtures may omit it. */
  reviewRequired?: boolean;
  reviewState?: ReviewState;
  /** Runtime-only non-fatal projection outcomes returned by create_session ACK. */
  creationWarnings?: SessionCreationWarning[];
  /** Runtime-only: 새 세션의 생성 후속 효과(폴더 배치 포함). 첫 턴 컨텍스트가 배치 기록 뒤에 지어지도록 기다리는 데 쓴다. */
  creationEffects?: Promise<void>;
  /** Durable central worktree binding. */
  worktreeId?: string;
  /** Runtime-only path revalidated immediately before every execution. */
  resolvedWorkspaceDir?: string;
  /** Runtime-only: 워크트리 치환 전 에이전트 프로필의 workspace_dir. 격리 계획의 host 기준 경로다. */
  profileWorkspaceDir?: string;

  /** Agent registry 프로필 id (sessions.agent_id 컬럼). */
  profileId?: string;
  /** Runtime-only profile selected when this session was created. */
  agentProfileSnapshot?: AgentProfile;
  /** Runtime-only portrait availability paired with agentProfileSnapshot. */
  agentProfileHasDbPortrait?: boolean;

  /** 외부 호출자 식별자. LLM proxy에서 `translate`, `recall` 등으로 사용. */
  clientId?: string | null;

  /** sessions.session_type 컬럼. Codex/Claude agent 세션은 "claude", LLM proxy는 "llm". */
  sessionType?: SessionType;

  /** LLM proxy 메타데이터. session_created wire에 포함된다. */
  llmProvider?: string | null;
  llmModel?: string | null;
  llmUsage?: Record<string, number> | null;
  /** Host-owned list-price total restored from the session metadata entry. */
  sessionCost?: SessionCostBase;

  /**
   * Codex SDK가 발급한 thread id. 첫 ThreadStartedEvent에서 어댑터가 채움.
   * sessions.claude_session_id 컬럼에 박힘 — Codex 백엔드라도 컬럼 의미가
   * "backend session id"로 일반화됨 (Phase A AgentProfile.backend 도입 정합).
   */
  codexThreadId?: string;

  callerSessionId?: string;
  callerInfo?: CallerInfo;
  replyLanguage?: CallerInfo["language"];
  lastInjectedReplyLanguage?: CallerInfo["language"];
  /** false면 위임 완료 시 caller 세션 completion relay를 발화하지 않는다. 기본 true. */
  notifyCompletion?: boolean;
  /** sessions.metadata JSONB array와 session_created.session.metadata에 싣는 세션 메타데이터. */
  metadata?: Array<Record<string, unknown>>;
  /** Durable marker for sessions that participate in persistent-agent workflows. */
  persistent?: boolean;
  /** Metadata-backed generation ledger used by persistent-agent sessions. */
  persistentGeneration?: PersistentGenerationState;
  /** Runtime marker for a generation rollover whose native ID may still rotate. */
  activeGenerationRollover?: ActiveGenerationRollover;
  /** Failure detail awaiting its durable metadata write before the legacy turn starts. */
  pendingPersistentGenerationRolloverFailure?: PersistentGenerationRolloverFailure;

  /** OpenAI Agents SDK serialized RunState restored from sessions.metadata. */
  agentsRunState?: string;
  agentsRunStateSchemaVersion?: string;
  agentsPendingApprovalId?: string;
  agentsPreviousResponseId?: string;
  agentsConversationId?: string;
  /** OpenAI Agents SDK Session items restored from sessions.metadata. */
  agentsSessionItems?: unknown[];
  /** Approval decision delivered before a resumed Agents engine is back in memory. */
  agentsQueuedToolApproval?: QueuedToolApprovalDecision;

  /** 모델 override (Codex SDK ThreadOptions.model). */
  model?: string | null;
  /** Stable node-local preset id selected for this session. */
  modelPreset?: string | null;
  /** Runtime backend resolved from modelPreset. Not persisted independently. */
  executionProvider?: string | null;
  modelPresetBackend?: BackendId;
  /** Backend recorded in session metadata, used until the preset is resolved. */
  recordedModelBackend?: string;
  /** Runtime env bundle resolved from modelPreset. Values never cross the wire. */
  modelPresetEnv?: Record<string, string>;
  /**
   * Runtime-only execution security decision for this session's turns. Never
   * persisted and not part of the persistence wire.
   */
  executionSecurity?: ExecutionSecurityDecision;
  requiredExecutionTier?: ExecutionSecurityDecision["tier"];
  /** Legacy per-task Claude OAuth token. Claude Code now resolves auth from its own config. */
  oauthToken?: string;
  /** 추론 모델 effort override. Codex는 ThreadOptions.modelReasoningEffort로 전달. */
  reasoningEffort?: ReasoningEffort;
  /**
   * Whether this session carries an effort decision at all. True for everything
   * this build creates; false only when hydrating a row written before migration
   * 089 (or by an older node mid-deploy), which keeps the pre-existing backend
   * behaviour. See session_effort_storage.resolveTurnReasoningEffort.
   */
  reasoningEffortRecorded?: boolean;
  /** 요청별 허용 도구 override. 없으면 AgentProfile.allowed_tools를 사용. */
  allowedTools?: string[];
  /** 요청별 금지 도구 override. 없으면 AgentProfile.disallowed_tools를 사용. */
  disallowedTools?: string[];
  /** 요청별 MCP 사용 여부. 기본값 true. Claude는 SDK mcpServers 로딩 게이트로 사용. */
  useMcp?: boolean;
  /** 요청별 Claude Agent SDK permission mode override. 없으면 AgentProfile 정책을 사용. */
  claudePermissionMode?: ClaudePermissionMode;

  /** 첫 turn prompt와 user_message.context에 함께 박을 외부 context items. */
  contextItems?: ContextItem[];

  /** 첫 turn user_message.attachments와 engine image 입력 분리에 사용할 원본 첨부 경로. */
  attachmentPaths?: string[];
  /** 첫 turn user_message.attachment_ids에 실을 첨부 자산 ID. */
  attachmentIds?: string[];
  /** 첨부 ID를 노드 로컬 경로에 연결하는 원본 binding. */
  attachmentBindings?: AttachmentPathBinding[];

  /**
   * B-6 context_builder: 사용자/위임자가 지정한 system_prompt. Python `task_models.Task.system_prompt`
   * 정합. context_builder가 folder_prompt와 조합하여 codex 첫 turn prompt에 prepend.
   *
   * codex SDK 0.155.1은 turn-level systemPrompt 미지원이라 prompt 문자열 prepend로 처리
   * (분석 캐시 `20260517-2338-codex-ts-context-builder-B-6.md` §B).
   */
  systemPrompt?: string;

  createdAt: Date;
  completedAt?: Date;

  /** DB events.id 최신값. event_append 반환값으로 갱신. */
  lastEventId: number;
  lastReadEventId: number;

  /** session_updated wire에 박힘 — 최종 assistant_message 또는 live text 누적 결과. */
  lastAssistantText?: string;
  lastProgressText?: string;

  /** 정상 완료 시 결과 텍스트, 실패 시 error 메시지. */
  result?: string;
  error?: string;

  /** Terminal reason is finalized once by TaskLifecycleTransition. */
  terminationReason?: TerminationReason;
  terminationDetail?: string | null;
  pendingTerminationHint?: PendingTerminationHint;
  pendingTerminationDetail?: string | null;
  terminationEventRecorded?: boolean;
  /** Immutable events.id of the first durable session_ended transition. */
  terminalEventId?: number;
  /**
   * 종료 사건의 의미 중복 키다. 처음 만든 값을 고정해 다시 보낼 때 바뀌지 않게 한다.
   * 등록이 지워지거나 completedAt이 다시 찍혀도 같은 종료는 같은 키로 올라간다.
   */
  terminalDedupeIdentity?: string;
  /**
   * 종료가 영구 거절되거나 다시 될 까닭 없이 거절된 러너 등록 번호다. 러너 복구가 그
   * 등록만 은퇴시켜, 같은 종료가 주기 훑기와 재시작에서 다시 올라가지 않게 한다.
   */
  rejectedTerminationRegistrationId?: string;
  /**
   * 러너 복구가 지금 처리 중인 러너 등록 번호다. 복구가 올린 종료가 거절되면 그 거절의 등록은
   * 중앙이 아는 실행 등록이 아니라 이 등록이다. 복구가 끝나면 지운다.
   */
  runnerRecoveryRegistrationId?: string;
  /** Claude Agent SDK 장기 실행 runtime 상태. */
  claudeRuntime?: ClaudeRuntimeState;

  // === 런타임 전용 (DB·wire에 직접 박지 않음) ===

  /** Rate-limit metadata retained for the terminal completion notification. */
  rateLimitStopInfo?: { rateLimitType?: string; resetsAt?: string };

  /** 현재 엔진 turn에 native-delivered 개입을 합류시키는 기존 receipt 경계. */
  activeDeliveryTurnReceipt?: ActiveDeliveryTurnReceipt;
  activeSteeringTurnId?: string;

  lastInjectedContextFingerprints?: Partial<Record<"assigned_cards" | "node_resources" | "card_assignee_replacement" | "persistent_report_visible", string>>;
  /** 후속 턴에 claude_session_id delta를 한 번만 주입하기 위한 런타임 마커. */
  lastInjectedClaudeSessionId?: string;

  /** 직전 턴의 시스템 종료 안내를 같은 종료 사건에 한 번만 붙이기 위한 런타임 마커. */
  lastSystemAbortNoticeKey?: string;

  /** 후속 턴에 caller_info delta를 한 번만 주입하기 위한 런타임 마커. */
  lastInjectedCallerInfo?: CallerInfo;

  /** 후속 턴에 실행 중 세션 delta만 주입하기 위한 런타임 마커. 마지막으로 모델에 알린 실행 중 세션 집합. */
  lastInjectedRunningSessions?: Record<string, string>;

  /** compact 직후 첫 사용자 메시지에서만 full context를 재주입하기 위한 런타임 플래그. */
  needsFullContextReinjection?: boolean;

  /** Durable one-shot guard restored from claude_backend_rollover metadata. */
  claudeBackendRolloverAttempts?: number;

  /** 롤오버 주기를 연 사유. 재시작 뒤에도 metadata에서 복원한다. */
  claudeBackendRolloverReason?: ClaudeBackendRolloverReason;

  /** Durable predecessor that scopes the active rollover recovery cycle. */
  claudeBackendRolloverCycleFrom?: string;

  /** Expected predecessor while a fresh Claude backend session is being established. */
  pendingClaudeBackendRolloverFrom?: string;

  /** Latest Claude context window telemetry retained between turns for incoming-size gating. */
  claudeContextUsage?: ObservedClaudeContextUsage;

  /** 진행 중 runner의 단일 정본. 엔진 capability와 command dispatcher는 원자적으로 구성된다. */
  runner?: TaskRunnerRuntime;

  /** Durable registration fence for events emitted by the attached runner. */
  executionRegistration?: ExecutionRegistration;
  runnerTerminalFact?: RunnerTerminalFact;
  pendingExecutionExpectedTerminalEventId?: number | null;

  /** Foreground result 뒤 detached work를 소유하여 다음 turn까지 보존된 runner. */
  runnerRetainedForDetachedWork?: boolean;

  /**
   * 턴이 끝난 순간 아직 돌고 있던 백그라운드 작업 수. 완료 알림이 보유 여부에
   * 맞는 한 줄을 붙일 때 쓴다. 런타임 전용이라 DB·wire에 박지 않는다.
   */
  backgroundRuntimeAtTurnEnd?: number;

  /** Runtime-only exact close claim; never persisted or sent over the wire. */
  runnerReleaseClaim?: RunnerReleaseClaim;

  /**
   * The attached runner is an offline replay handle over durable records, not
   * a live child process.
   *
   * Retention exists to keep Claude background work running inside a live
   * child. Retaining a handle whose process is gone keeps `task.runner` set
   * forever, and `startNewExecution` refuses to run while a runner is attached —
   * so the session could never execute again, and every intervention queued
   * itself behind a turn that would never come (260820 incident).
   */
  runnerIsOfflineReplay?: boolean;

  /** task_executor.startNewExecution 반환 promise. shutdown 시 await. */
  executionPromise?: Promise<void>;
  stoppedExecutionDrain?: Promise<void>;

  /** Runtime-only: 시작된 실행의 첫 턴 이벤트가 관찰될 때(실패·종료에서도) 풀리는 신호. */
  turnStartSignal?: TurnStartSignal;

  /** Single execution startup barrier. */
  executionActivation?: ExecutionActivation;

  /**
   * Runtime-only: a deterministic execution preparation failure already closed
   * its own delivery. The queued terminal drain must not resume other queued
   * input automatically after that failure; an explicit resume clears this.
   */
  queuedTerminalResumeBlocked?: boolean;
  discardingQueue?: boolean;

  /**
   * Runtime-only explicit cancel request serialized against turn finalization.
   * Only `state/node_barrier_assignment` writes this and `interruptBarrierKind`.
   */
  readonly interruptRequest?: Promise<boolean>;

  /**
   * Runtime-only: which barrier `interruptRequest` currently is. A stop that
   * meets an intervention handoff waits for it and then takes the ordinary
   * stop path; a stop that meets a stop joins it (`state/node_barrier_*`).
   * Absent while `interruptRequest` is set means a stop barrier.
   */
  readonly interruptBarrierKind?: NodeBarrierKind;

  /**
   * Runtime-only: a delete is in flight. An instruction queued while stopping
   * is not restarted after the stop when the session is being deleted.
   */
  deletionRequested?: boolean;

  /** DB에서 복원된 task인지 여부. 실행 중 메모리 task와 구분할 때 사용. */
  hydratedFromDb?: boolean;

  /**
   * 수용된 개입 메시지의 전달 보존 큐 (B-4, claude `task_manager.py:603-609`의
   * asyncio.Queue 정본과 의미 동등). 큐는 개입을 예외나 실패로 바꾸지 않는다.
   *
   * 단일 process·단일 task_manager Map이라 별도 mutex 불요 — async await 경계만 정합.
   */
  interventionQueue: InterventionMessage[];

}
