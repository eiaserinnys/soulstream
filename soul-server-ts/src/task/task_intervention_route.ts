import { randomUUID } from "node:crypto";
import { SessionIsolationUnavailableError } from "../runner/session_filesystem_errors.js";
import { isEffectivePermissionIsolation } from "../security/session_isolation_contract.js";

import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import type { Logger } from "pino";
import type { ContextItem } from "@soulstream/wire-schema";

import type {
  AutoResumeCallback,
  AutoResumeTransition,
} from "./task_auto_resume_transition.js";
import type { SessionDeliveryRow, DeliveryIntent } from "@soulstream/wire-schema/session-delivery";
import {
  isActiveTaskStatus,
  type CallerInfo,
  type InterventionMessage,
  type Task,
} from "./task_models.js";
import type {
  RunningInterventionResult,
  RunningInterventionTransition,
} from "./task_running_intervention_transition.js";
import type {
  DeliveryLedgerAdmission,
  TaskDeliveryLedgerGate,
} from "./task_delivery_ledger_gate.js";
import { readCanonicalDeliveryPayload } from "./delivery_payload.js";
import type { SessionNotificationPublisher } from "./task_session_notification.js";
import { hasLiveExecutionEvidence } from "./task_execution_evidence.js";
import { restartQueuedAfterStop, stopEndOf } from "./task_stopping_intervention.js";
import { interventionQueuePosition } from "./task_intervention_queue.js";
import { ExecutionAdmissionInFlightError } from "./execution_admission_errors.js";
import {
  appendSystemAbortNotice,
  type PreviousSessionTermination,
} from "./system_abort_notice.js";
import {
  isNotificationDeliveryIntent,
} from "./session_delivery_notification_payload.js";

type NotificationPublication = Awaited<
  ReturnType<SessionNotificationPublisher["publish"]>
>;

/**
 * `addIntervention` 결과. Python `task_manager.add_intervention` L590-595 정본 형상.
 *
 * - running 세션 → `engine.intervene()`가 현재 전달하면 `{delivered: true}`,
 *   전달하지 못하면 소비 시점과 사유가 명시된 queue/defer 결과.
 * - active 상태에서 논리 turn이 완료되었거나 terminal task가 재개되면
 *   `{autoResumed: true}`.
 * - 재생 원장에 이미 반영된 전송은 `{suppressed: true}`.
 * - running task는 실제 전달 또는 queue/defer 결과를 반환한다.
 */
export type AddInterventionResult = InterventionOutcome & {
  deliveryLedgerDeferred?: true;
};

type InterventionOutcome =
  | RunningInterventionResult
  | { delivered: true; reason: string }
  | { autoResumed: true }
  | { suppressed: true; deliveryId: string; reason: string }
  /**
   * 실행 접수 경합. 시동은 거절됐지만 메시지는 이미 노드 큐에 올라갔으므로
   * 호출자는 실패로 알고 다시 보내면 안 된다(카드 #1745).
   */
  | {
      delivered: false;
      queued: true;
      queuePosition: number;
      consumeWhen: "next_turn";
      reason: "execution_admission_in_flight";
    };

/** addIntervention이 받는 메시지. dispatcher가 wire payload에서 조립. */
export interface AddInterventionParams {
  requiredExecutionTier?: Task["requiredExecutionTier"];
  steeringNextTurn?: boolean;
  agentSessionId: string;
  text: string;
  user: string;
  conversationText?: string;
  callerInfo?: CallerInfo;
  attachmentPaths?: string[];
  attachmentIds?: string[];
  attachmentBindings?: AttachmentPathBinding[];
  purpose?: "cache_keepalive";
  context?: ContextItem[];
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
  deliveryPreDispatched?: boolean;
  deliveryPayloadHash?: string;
  deliveryAttemptCount?: number;
  followupAttempt?: number;
  followupKey?: string;
  followupTaskIds?: string[];
  /** Exact JSONB/hash read back from a durable delivery row. Internal; never wire-forwarded. */
  storedDeliveryPayload?: Record<string, unknown>;
  storedDeliveryPayloadHash?: string;
  closeOnWorktreeBusy?: true;
  /** Durable observer proved the prior attempt never exposed content to the target. */
  targetContentReceiptAbsent?: boolean;
  /**
   * Scheduler dispatch must not rely on the in-memory fallback queue. When false,
   * a running task that cannot be intervened returns an explicit deferred result so
   * the caller can keep its durable store active and retry later.
   */
  queueIfRunning?: boolean;
}

/**
 * `addIntervention`의 auto-resume 경로 콜백.
 *
 * Task가 completed/error/interrupted일 때 route는 status를 "running"으로 돌리는
 * transition에 본 콜백을 넘긴다. 콜백은 executor의 현재 실행 진입점을 호출할 책임.
 * design-principles §1(지식 경계) — task route는 executor를 알지 않는다.
 */
export type StartExecutionCallback = AutoResumeCallback;

export interface TaskInterventionRouteDeps {
  getTask(sessionId: string): Task | undefined;
  loadEvictedTask(sessionId: string): Promise<Task | null>;
  rememberTask(task: Task): void;
  runningInterventionTransition: Pick<
    RunningInterventionTransition,
    "deliver" | "queueOnly"
  >;
  autoResumeTransition: Pick<AutoResumeTransition, "resume">;
  deliveryLedgerGate?: Pick<
    TaskDeliveryLedgerGate,
    "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator"
      | "recordNotificationPublished" | "recordNotificationFailure"
  >;
  sessionNotificationPublisher?: Pick<SessionNotificationPublisher, "publish">;
  resolveNotificationScope?: (sessionId: string, deliveryId: string) => Promise<boolean>;
  /**
   * Stored session row read used only to tell whether the previous turn ended
   * for a system reason while the in-memory task still looks active. Optional
   * so route-only compositions keep their current dependency surface.
   */
  readSessionTermination?: (
    sessionId: string,
  ) => Promise<PreviousSessionTermination | null>;
  logger?: Pick<Logger, "warn">;
  /**
   * Existing interrupted transition used to retire a task whose startup can no
   * longer finish. Optional so route-only compositions and tests keep their
   * current dependency surface.
   */
  projectClosedRunner?: (task: Task, detail: string) => Promise<boolean>;
  /** 멈추는 중에 쌓은 지시로 멈춤이 끝난 뒤 다시 띄운다(끝난 뒤 쌓인 지시 다시 띄우기). */
  resumeQueuedAfterStop?: (task: Task, onResume: StartExecutionCallback) => Promise<boolean>;
}

/**
 * Owns public intervention route policy.
 *
 * Active status is the single authority for routing an intervention to the
 * attached runner. RunningInterventionTransition and AutoResumeTransition own
 * side-effect order. This route owns task resolution, transition selection,
 * public result forwarding, and onResume callback wiring.
 */
export class TaskInterventionRoute {
  private readonly ensuring = new Map<string, Promise<unknown>>();
  constructor(private readonly deps: TaskInterventionRouteDeps) {}

  /** Explicit start intent never adds a message to an already live execution. */
  async ensureRunning(params: AddInterventionParams, onResume: StartExecutionCallback) {
    const previous = this.ensuring.get(params.agentSessionId);
    const work = (async () => {
      if (previous) await previous.catch(() => undefined);
      const task = await this.resolveTask(params.agentSessionId);
      await this.awaitInitializingTask(task);
      // 멈추는 중이거나 종료를 올리는 중인 실행은 끝나 가는 실행이다. 그 실행으로 답하면
      // 시작 프롬프트가 사라지므로 멈춤이 끝나기를 기다린 뒤 새 실행으로 시작한다. 종료를
      // 올리는 중은 상태가 이미 끝남이라 새 실행 길이 앞 실행이 빠지기를 기다린다(U5b).
      await stopEndOf(task);
      const live = hasLiveExecutionEvidence(task) && isActiveTaskStatus(task.status);
      if (!live) await this.addIntervention(params, onResume, true);
      const execution = task.executionRegistration;
      if (!execution) throw new Error("실행 등록을 확인하지 못했습니다. 같은 요청을 다시 확인하세요.");
      return {state: live ? "already_running" as const : "started" as const, execution};
    })();
    this.ensuring.set(params.agentSessionId, work);
    try {return await work;} finally {
      if (this.ensuring.get(params.agentSessionId) === work) this.ensuring.delete(params.agentSessionId);
    }
  }

  async addIntervention(
    params: AddInterventionParams,
    onResume: StartExecutionCallback,
    ensureOnly = false,
  ): Promise<AddInterventionResult> {
    const request = this.deps.deliveryLedgerGate
      ? ensureHumanDeliveryIdentity(params)
      : params;
    // Every session-directed message enters through the same delivery admission check.
    // The admitted delivery identifies the recorded sender permissions for notifications,
    // including locally produced and recovered notifications that bypass the orchestrator router.
    const task = await this.resolveTask(params.agentSessionId);
    const admission = this.deps.deliveryLedgerGate
      ? await this.deps.deliveryLedgerGate.admit(request)
      : { kind: "legacy" } as const;
    const initialMessage: InterventionMessage = {
      text: request.text,
      user: request.user,
      conversationText: request.conversationText,
      callerInfo: request.callerInfo,
      attachmentPaths: request.attachmentPaths,
      attachmentIds: request.attachmentIds,
      attachmentBindings: request.attachmentBindings,
      purpose: request.purpose,
      context: request.context,
      source: request.source,
      rateLimitType: request.rateLimitType,
      resetsAt: request.resetsAt,
      deliveryId: request.deliveryId,
      deliveryIntent: request.deliveryIntent,
      completionId: request.completionId,
      relationKey: request.relationKey,
      producerTerminalRevision: request.producerTerminalRevision,
      parentDeliveryId: request.parentDeliveryId,
      callerTurnId: request.callerTurnId,
      deliveryCreatedAt: request.deliveryCreatedAt,
      deliveryAttemptToken: request.deliveryAttemptToken,
      followupAttempt: request.followupAttempt,
      followupKey: request.followupKey,
      followupTaskIds: request.followupTaskIds,
      storedDeliveryPayload: request.storedDeliveryPayload,
      storedDeliveryPayloadHash: request.storedDeliveryPayloadHash,
    };
    if (admission.kind === "suppressed") {
      return {
        suppressed: true,
        deliveryId: admission.deliveryId,
        reason: admission.reason,
      };
    }
    if (admission.kind === "already_accepted") {
      return { delivered: true, reason: admission.reason };
    }
    const message = admission.kind === "admitted"
      ? hydrateStoredDeliveryMessage(initialMessage, admission.row)
      : initialMessage;
    const ledgerDeferral = admission.kind === "admitted" && admission.preDispatched
      ? { deliveryLedgerDeferred: true as const }
      : {};

    let ledgerResultRecorded = false;
    let deferredResume: {
      task: Task;
      activation?: Task["executionActivation"];
    } | undefined;
    let deferredResumeStarted = false;
    let startedActivation: Task["executionActivation"];
    let notificationDisposition: "queued" | "auto_resume" | undefined;
    let notificationPublication: NotificationPublication | undefined;
    let restartAfterStop: Promise<void> | undefined;
    const startDeferredResumeOnce = (): void => {
      if (deferredResumeStarted || !deferredResume) return;
      deferredResumeStarted = true;
      const resume = deferredResume;
      deferredResume = undefined;
      startedActivation = resume.activation;
      try {
        if (resume.activation) onResume(resume.task, resume.activation);
        else onResume(resume.task);
      } catch (error) {
        resume.activation?.reject(error);
        throw error;
      }
    };
    try {
      if (this.deps.deliveryLedgerGate) {
        const rechecked = await this.deps.deliveryLedgerGate.beginDispatch(
          admission,
        );
        if (rechecked.kind === "suppressed") {
          return {
            suppressed: true,
            deliveryId: rechecked.deliveryId,
            reason: rechecked.reason,
          };
        }
      }
      const scopedNotification = !request.steeringNextTurn && admission.kind === "admitted"
        && isNotificationDeliveryIntent(admission.row.intent)
        && await this.deps.resolveNotificationScope?.(task.agentSessionId, admission.row.delivery_id);
      const steeringNextTurn = request.steeringNextTurn || scopedNotification;
      // Read before the activation wait so a concurrent resume that starts
      // while this read is in flight is still caught by the loop below.
      await appendSystemAbortNotice(task, message, {
        readSessionTermination: this.deps.readSessionTermination,
        logger: this.deps.logger,
      });
      // Keep concurrent inputs behind whichever execution activation currently
      // owns startup, including the running projection before its callback starts.
      let awaitedActivation: Task["executionActivation"];
      do {
        awaitedActivation = task.executionActivation;
        await this.awaitInitializingTask(task);
      } while (
        task.executionActivation !== undefined
        && task.executionActivation !== awaitedActivation
      );
      const taskRoute = interventionTaskRoute(task);
      if (taskRoute === "activating") {
        throw new Error(
          `execution activation did not reach running state for ${task.agentSessionId}`,
        );
      }
      const isRunning = taskRoute === "running";
      const heldHumanRetry = admission.kind === "admitted"
        && admission.row.intent === "human_live_steer"
        && hasAcceptedHumanInput(admission.row)
        && !request.targetContentReceiptAbsent;
      let result: AddInterventionResult;
      const stopEnd = ensureOnly ? undefined : stopEndOf(task);
      if (
        (request.requiredExecutionTier === "restricted" || scopedNotification)
        && (isRunning || stopEnd)
        && !isEffectivePermissionIsolation(task.runner?.isolation)
        && !(steeringNextTurn && task.runner?.engine.backendId === "claude")
      ) {
        throw new SessionIsolationUnavailableError("The active execution does not satisfy the required sandbox policy");
      }
      if (stopEnd) {
        // 멈추는 중에는 끊길 턴에 넣지 않고 멈춤 장벽도 건드리지 않는다. 대기 줄에 쌓고
        // 멈춤이 끝나면 한 번 다시 띄운다(카드 #1266 U5b, 바깥 요청 칸 stopping/intervene).
        result = await this.deps.runningInterventionTransition.queueOnly(task, message);
        restartAfterStop = stopEnd;
        if (admission.kind === "admitted" && isNotificationDeliveryIntent(admission.row.intent)) {
          notificationDisposition = "queued";
        }
      } else if (isRunning && ensureOnly) {
        result = {suppressed:true,deliveryId:request.deliveryId ?? "",reason:"already_running"};
      } else if (isRunning) {
        result = heldHumanRetry || steeringNextTurn
          ? await this.deps.runningInterventionTransition.queueOnly(task, message)
          : await this.deps.runningInterventionTransition.deliver(task, message, {
              queueIfUndelivered: request.queueIfRunning ?? true,
            });
        if (
          admission.kind === "admitted"
          && isNotificationDeliveryIntent(admission.row.intent)
          && "queued" in result
          && result.queued
        ) {
          notificationDisposition = "queued";
        }
      } else if (heldHumanRetry && task.status !== "completed") {
        result = await this.deps.runningInterventionTransition.queueOnly(task, message);
      } else if (admission.kind === "admitted") {
        const deferResumeUntilQueued: StartExecutionCallback = (resumedTask, activation) => {
          deferredResume = { task: resumedTask, activation };
        };
        const admittedLedgerGate = this.deps.deliveryLedgerGate;
        result = await this.deps.autoResumeTransition.resume(
          task,
          message,
          deferResumeUntilQueued,
          {
            ...(admittedLedgerGate
              ? {
                  afterRunningTransition: async () => {
                    await admittedLedgerGate.recordResult(admission, {
                      autoResumed: true,
                    });
                    ledgerResultRecorded = true;
                  },
                }
              : {}),
          },
        );
      } else {
        result = await this.deps.autoResumeTransition.resume(
          task,
          message,
          (resumedTask, activation) => {
            startedActivation = activation;
            return activation
              ? onResume(resumedTask, activation)
              : onResume(resumedTask);
          },
        );
      }
      if (
        admission.kind === "admitted"
        && isNotificationDeliveryIntent(admission.row.intent)
        && "autoResumed" in result
      ) {
        notificationDisposition = "auto_resume";
      }
      if (this.deps.deliveryLedgerGate && !ledgerResultRecorded) {
        await this.deps.deliveryLedgerGate.recordResult(
          admission,
          result,
        );
        ledgerResultRecorded = true;
      }
      if (notificationDisposition && this.deps.sessionNotificationPublisher) {
        notificationPublication = await this.deps.sessionNotificationPublisher.publish(
          task,
          message,
          notificationDisposition,
        );
        if (notificationDisposition !== "auto_resume") {
          await this.projectNotificationPublication(
            admission,
            notificationPublication,
          );
        }
      }
      // A terminal delivery must exist durably in `queued` before the executor
      // can dequeue it. A worker crash before this callback is recoverable from
      // the ledger; starting first would leave a running task with no receipt.
      startDeferredResumeOnce();
      if (restartAfterStop) {
        void restartQueuedAfterStop(task, restartAfterStop, onResume, {
          ...this.deps,
          ensuring: (sessionId) => this.ensuring.has(sessionId),
        });
      }
      if ("autoResumed" in result && startedActivation) {
        await startedActivation.promise;
      }
      if (notificationDisposition === "auto_resume" && notificationPublication) {
        await this.projectNotificationPublication(admission, notificationPublication);
      }
      return { ...result, ...ledgerDeferral };
    } catch (err) {
      if (err instanceof ExecutionAdmissionInFlightError) {
        const queuePosition = interventionQueuePosition(task, message);
        if (queuePosition !== null) {
          const competingSettlement = settleAdmissionConflict(
            task.executionPromise,
            task.executionActivation,
          );
          // The instruction is already in the node queue. The caller saw a
          // failure only because a competing execution held the admission;
          // reporting it as queued stops the caller from resending it and
          // producing a second turn. The competing execution's end (or its
          // terminal event) re-drives this queue through the same paths the
          // stop and terminal drains use.
          void restartQueuedAfterStop(task, competingSettlement, onResume, {
            ...this.deps,
            ensuring: (sessionId) => this.ensuring.has(sessionId),
          });
          return {
            delivered: false,
            queued: true,
            queuePosition,
            consumeWhen: "next_turn",
            reason: "execution_admission_in_flight",
            ...ledgerDeferral,
          };
        }
      }
      let recoveryError: unknown;
      if (!deferredResumeStarted && deferredResume) {
        deferredResume = undefined;
      }
      if (this.deps.deliveryLedgerGate && !ledgerResultRecorded) {
        try {
          await this.deps.deliveryLedgerGate.deferFailureToCoordinator(
            admission,
            err,
            request.closeOnWorktreeBusy,
          );
        } catch (deferFailureToCoordinatorError) {
          recoveryError ??= deferFailureToCoordinatorError;
        }
      }
      if (recoveryError && err instanceof Error && err.cause === undefined) {
        err.cause = recoveryError;
      }
      throw err;
    }
  }

  private async awaitInitializingTask(task: Task): Promise<void> {
    const activation = task.executionActivation?.promise;
    if (activation) {
      await activation;
      return;
    }
    if (task.status === "initializing") {
      // A task restored from the DB as initializing lost its in-memory barrier
      // with the restart and has no durable registration either; nothing can
      // finish that startup. Retire it through the existing interrupted
      // transition so the delivery can auto-resume like any finished session.
      if (
        this.deps.projectClosedRunner
        && task.hydratedFromDb === true
        && task.executionRegistration === undefined
      ) {
        await this.deps.projectClosedRunner(
          task,
          "soul-server 재시작으로 시작 장벽을 잃은 세션을 거두었습니다",
        );
        return;
      }
      throw new Error(
        `initializing task has no activation barrier: ${task.agentSessionId}`,
      );
    }
  }

  private async projectNotificationPublication(
    admission: DeliveryLedgerAdmission,
    publication: NotificationPublication,
  ): Promise<void> {
    if (!this.deps.deliveryLedgerGate) return;
    if (publication.published) {
      await this.deps.deliveryLedgerGate.recordNotificationPublished?.(
        admission,
        publication.targetReceiptId,
      );
      return;
    }
    await this.deps.deliveryLedgerGate.recordNotificationFailure?.(
      admission,
      "session_notification persistence failed",
    );
  }

  private async resolveTask(agentSessionId: string): Promise<Task> {
    const activeTask = this.deps.getTask(agentSessionId);
    if (activeTask) return activeTask;

    const loaded = await this.deps.loadEvictedTask(agentSessionId);
    if (!loaded) {
      throw new Error(`Task not found: ${agentSessionId}`);
    }
    this.deps.rememberTask(loaded);
    return loaded;
  }
}

function hasAcceptedHumanInput(row: SessionDeliveryRow): boolean {
  return Boolean(row.queued_at) || Boolean(row.dispatching_at);
}

/**
 * 경합 상대 실행과 활성이 끝나기를 기다린다. 실패는 삼킨다. 이 기다림은 큐를
 * 다시 띄울 시점을 정할 뿐이고, 상대의 실패는 그 실행의 길이 이미 다룬다.
 */
function settleAdmissionConflict(
  execution: Task["executionPromise"],
  activation: Task["executionActivation"],
): Promise<void> {
  const settle = (promise: Promise<unknown> | undefined): Promise<void> =>
    promise === undefined
      ? Promise.resolve()
      : promise.then(() => undefined, () => undefined);
  return Promise.all([settle(execution), settle(activation?.promise)])
    .then(() => undefined);
}

function interventionTaskRoute(
  task: Task,
): "running" | "activating" | "auto-resume" {
  if (task.status === "initializing") return "activating";
  if (!isActiveTaskStatus(task.status)) return "auto-resume";
  // Upstream commands wait for RunnerRecoveryCoordinator.scanOnce() before
  // entering this route. During adoption durable ownership protects the gap
  // before the runner finishes attaching; after attachment the dispatcher
  // owns the live command. `executionPromise` is not sufficient: it remains
  // pending briefly after a logical terminal event while that old host command
  // drains, and treating it as a live turn would steal the successor message.
  return hasLiveExecutionEvidence(task) ? "running" : "auto-resume";
}

export function ensureHumanDeliveryIdentity(
  params: AddInterventionParams,
): AddInterventionParams {
  if (params.deliveryIntent) return params;
  const deliveryId = randomUUID();
  return {
    ...params,
    source: params.source ?? "user_message",
    deliveryId,
    deliveryIntent: "human_live_steer",
    completionId: `message:${deliveryId}`,
    relationKey: `user_message:${params.agentSessionId}:${deliveryId}`,
    deliveryCreatedAt: new Date().toISOString(),
  };
}

function hydrateStoredDeliveryMessage(
  message: InterventionMessage,
  row: SessionDeliveryRow,
): InterventionMessage {
  const canonical = readCanonicalDeliveryPayload(row.payload);
  return {
    ...message,
    text: canonical.text,
    user: canonical.user,
    conversationText: canonical.conversationText,
    callerInfo: canonical.callerInfo,
    rateLimitType: canonical.rateLimitType,
    resetsAt: canonical.resetsAt,
    attachmentPaths: canonical.attachmentPaths,
    attachmentIds: canonical.attachmentIds,
    attachmentBindings: canonical.attachmentBindings,
    context: canonical.context,
    followupKey: canonical.followupKey,
    followupAttempt: canonical.followupAttempt,
    followupTaskIds: canonical.followupTaskIds,
    source: row.source,
    deliveryId: row.delivery_id,
    deliveryIntent: row.intent,
    completionId: row.completion_id ?? undefined,
    relationKey: row.relation_key,
    producerTerminalRevision: row.producer_terminal_revision ?? undefined,
    parentDeliveryId: row.parent_delivery_id ?? undefined,
    callerTurnId: row.caller_turn_id ?? undefined,
    deliveryCreatedAt: row.created_at.toISOString(),
    deliveryAttemptToken: row.attempt_token ?? undefined,
    storedDeliveryPayload: row.payload,
    storedDeliveryPayloadHash: row.payload_hash,
  };
}
