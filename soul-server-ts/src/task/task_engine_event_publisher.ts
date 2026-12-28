import { stampUsageProvider } from "./usage_provider.js";
import type { Logger } from "pino";

import {
  clearEventPersistenceInternals,
  shouldPersistEvent,
  type EventSideEffectOptions,
  type EventPersistence,
} from "../db/event_persistence.js";
import { claudeAccountErrorMessage, isUsageLimitStopErrorCode } from "../engine/usage_limit_stop.js";
import type { BackendId, SSEEventPayload } from "../engine/protocol.js";
import type { SessionBroadcaster } from "../upstream/session_broadcaster.js";
import type { EventOutboxSessionEffect } from "../upstream/event_outbox.js";

import { applyClaudeRuntimeEvent } from "./claude_runtime_state.js";
import type { Task } from "./task_models.js";
import { buildSessionCostMetadataEntry } from "./task_metadata.js";
import { ANTIGRAVITY_DEFAULT_CONVERSATION, antigravityDefaultConversation } from "./antigravity_default_conversation.js";
import { recordTerminationHint } from "./task_termination.js";
import { TransientEventLogAggregator } from "./transient_event_log_aggregator.js";

export interface TaskEngineEventPublisherDeps {
  broadcaster: SessionBroadcaster;
  logger: Logger;
  persistence: EventPersistence;
  transientEventLogAggregator?: TransientEventLogAggregator;
}

/**
 * Owns engine-yielded timeline event publication.
 *
 * Initial user/system events, intervention events, and response-resolution events
 * have separate publishers. This class only handles events yielded by EnginePort.
 */
export class TaskEngineEventPublisher {
  private readonly transientEventLogAggregator: TransientEventLogAggregator;

  constructor(private readonly deps: TaskEngineEventPublisherDeps) {
    this.transientEventLogAggregator = deps.transientEventLogAggregator ??
      new TransientEventLogAggregator(deps.logger);
  }

  async publishEngineEvent(
    task: Task,
    event: SSEEventPayload,
    options: { alreadyPersisted?: boolean; backend?: BackendId } & EventSideEffectOptions = {},
  ): Promise<void> {
    const eventType = (event as { type: string }).type;

    const payload = event as Record<string, unknown>;
    if (!options.alreadyPersisted || !("usage_provider" in payload)) {
      stampUsageProvider(payload, task.executionProvider ?? null);
    }
    const message = eventType === "error"
      ? claudeAccountErrorMessage((event as { error_code?: string }).error_code, task.replyLanguage, (event as { account_reason?: string }).account_reason)
      : undefined;
    if (message) {
      event = { ...event, message } as SSEEventPayload;
      if (task.pendingTerminationHint === "limit_hit") {
        delete task.pendingTerminationHint;
        delete task.rateLimitStopInfo;
      }
      recordTerminationHint(task, "error_aborted", message);
    }

    if (eventType === "error" && payload.fatal !== false && (
      payload.error_code === "codex_auth_required" || payload.error_code === "antigravity_auth_required"
      || payload.error_code === "claude_auth_required" || payload.error_code === "claude_accounts_need_relogin"
    )) {
      recordTerminationHint(task, payload.usage_provider ? "auth_required" : "error_aborted",
        message ?? String(payload.message ?? ""));
    }
    const sessionEffect = this.captureSessionId(task, event, eventType);
    this.captureGenerationFirstCall(task, event, eventType);
    this.captureClaudeRuntimeState(task, event);
    this.captureCompactReinjectionNeed(task, eventType);
    this.captureRateLimitStopInfo(task, event, eventType);
    this.captureTerminationHint(task, event, eventType);
    const persistent = options.alreadyPersisted && shouldPersistEvent(event)
      ? true
      : await this.enqueuePersistentEventIfNeeded(task, event, sessionEffect);
    if (options.alreadyPersisted) clearEventPersistenceInternals(event);
    await this.captureAntigravityConversation(task, event, options.backend);
    await this.captureSessionCost(task, event, eventType);
    if (!persistent) {
      await this.broadcastTransientEvent(task, event, eventType);
    }
    await this.handleSideEffects(
      task,
      event,
      eventType,
      options.isCacheKeepaliveTurn ? { isCacheKeepaliveTurn: true } : undefined,
    );
  }

  private captureClaudeRuntimeState(task: Task, event: SSEEventPayload): void {
    applyClaudeRuntimeEvent(task, event);
  }

  private async captureAntigravityConversation(task: Task, event: SSEEventPayload, backend?: BackendId): Promise<void> {
    if ((backend ?? task.modelPresetBackend ?? task.recordedModelBackend) !== "antigravity" || event.type !== "session"
      || event.session_id !== task.codexThreadId || antigravityDefaultConversation(task) === event.session_id) return;
    const entry = { type: ANTIGRAVITY_DEFAULT_CONVERSATION, value: event.session_id };
    await this.deps.persistence.enqueueMetadataEffect(task.agentSessionId, entry, {
      replaceExistingType: ANTIGRAVITY_DEFAULT_CONVERSATION, waitForAck: true,
      ...(task.executionRegistration ? { registrationId: task.executionRegistration.registrationId } : {}),
    });
    task.metadata = [...(task.metadata ?? []).filter(item => item.type !== ANTIGRAVITY_DEFAULT_CONVERSATION), entry];
  }

  private async captureSessionCost(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
  ): Promise<void> {
    if (eventType !== "complete") return;
    const usd = (event as { session_cost_usd?: unknown }).session_cost_usd;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return;

    const next = {
      usd,
      partial: (event as { session_cost_partial?: unknown }).session_cost_partial === true,
    };
    if (task.sessionCost?.usd === next.usd && task.sessionCost.partial === next.partial) return;

    task.sessionCost = next;
    const entry = buildSessionCostMetadataEntry(next);
    task.metadata = [
      ...(task.metadata ?? []).filter((item) => item.type !== "session_cost"),
      entry,
    ];
    try {
      await this.deps.persistence.enqueueMetadataEffect(task.agentSessionId, entry, {
        replaceExistingType: "session_cost",
        ...(task.executionRegistration
          ? { registrationId: task.executionRegistration.registrationId }
          : {}),
      });
    } catch (err) {
      this.deps.logger.warn(
        { err, sessionId: task.agentSessionId, eventType },
        "session cost metadata persistence failed",
      );
    }
  }

  private captureGenerationFirstCall(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
  ): void {
    const active = task.activeGenerationRollover;
    if (eventType !== "complete" || !active || active.firstCompleteObserved) return;
    active.firstCompleteObserved = true;
    const firstCall = (event as { first_call?: unknown }).first_call;
    if (!firstCall || typeof firstCall !== "object" || Array.isArray(firstCall)) return;
    const record = firstCall as Record<string, unknown>;
    const inputTokens = record.input_tokens;
    const cachedInputTokens = record.cached_input_tokens;
    if (
      typeof inputTokens !== "number"
      || !Number.isFinite(inputTokens)
      || inputTokens < 0
      || typeof cachedInputTokens !== "number"
      || !Number.isFinite(cachedInputTokens)
      || cachedInputTokens < 0
    ) {
      return;
    }
    active.firstCall = { inputTokens, cachedInputTokens };
  }

  private captureCompactReinjectionNeed(task: Task, eventType: string): void {
    if (eventType !== "compact") return;
    task.needsFullContextReinjection = true;
  }

  private captureTerminationHint(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
  ): void {
    if (eventType === "credential_alert") {
      const alert = event as {
        status?: unknown;
        message?: unknown;
        detail?: unknown;
      };
      // allowed_warning is observability only. A hard limit is terminalized by
      // the existing rejected + fatal-error contract.
      if (alert.status !== "rejected") return;
      const detail = alert.message ?? alert.detail;
      recordTerminationHint(
        task,
        "limit_hit",
        typeof detail === "string" ? detail : "credential_alert",
      );
      return;
    }
    if (eventType === "error") {
      if (task.pendingTerminationHint === "limit_hit") return;
      const error = event as {
        error_code?: unknown;
        message?: unknown;
      };
      if (!isUsageLimitStopErrorCode(error.error_code)) return;
      recordTerminationHint(
        task,
        "limit_hit",
        typeof error.message === "string" && error.message.length > 0
          ? error.message
          : error.error_code as string,
      );
    }
  }

  private captureRateLimitStopInfo(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
  ): void {
    if (eventType !== "error") return;
    const error = event as {
      error_code?: unknown;
      rate_limit_type?: unknown;
      resets_at?: unknown;
    };
    if (!isUsageLimitStopErrorCode(error.error_code)) return;

    const rateLimitType = typeof error.rate_limit_type === "string"
      ? error.rate_limit_type
      : undefined;
    const resetsAt = typeof error.resets_at === "string"
      ? error.resets_at
      : undefined;
    task.rateLimitStopInfo = rateLimitType !== undefined || resetsAt !== undefined
      ? {
        ...(rateLimitType !== undefined ? { rateLimitType } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      }
      : undefined;
  }

  private captureSessionId(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
  ): EventOutboxSessionEffect | undefined {
    if (eventType !== "session") return undefined;

    const sid = (event as { session_id?: unknown }).session_id;
    if (typeof sid !== "string") return undefined;

    const rolloverFrom = task.pendingClaudeBackendRolloverFrom;
    if (rolloverFrom !== undefined) {
      if (task.codexThreadId !== rolloverFrom) {
        throw new Error("Claude backend rollover predecessor changed before session capture");
      }
      if (sid === rolloverFrom) {
        throw new Error("Claude backend rollover returned the exhausted session ID");
      }
      task.codexThreadId = sid;
      task.pendingClaudeBackendRolloverFrom = undefined;
      return {
        kind: "rotate_backend_session_id",
        expected_backend_session_id: rolloverFrom,
        backend_session_id: sid,
      };
    }

    const generationRolloverFrom = task.activeGenerationRollover?.fromBackendSessionId;
    if (
      generationRolloverFrom !== undefined
      && task.codexThreadId === generationRolloverFrom
    ) {
      if (sid === generationRolloverFrom) {
        throw new Error("Persistent generation rollover returned the previous session ID");
      }
      task.codexThreadId = sid;
      return {
        kind: "rotate_backend_session_id",
        expected_backend_session_id: generationRolloverFrom,
        backend_session_id: sid,
      };
    }

    if (task.codexThreadId) {
      const previousId = task.codexThreadId;
      if (event.type === "session" && event.resume_lost_from === previousId && sid !== previousId) {
        task.codexThreadId = sid;
        this.deps.logger.warn({ sessionId: task.agentSessionId }, "Backend conversation could not be resumed; continuing in a new conversation without its previous context");
        return { kind: "rotate_backend_session_id", expected_backend_session_id: previousId, backend_session_id: sid };
      }
      return undefined;
    }

    task.codexThreadId = sid;
    return { kind: "set_backend_session_id", backend_session_id: sid };
  }

  private async enqueuePersistentEventIfNeeded(
    task: Task,
    event: SSEEventPayload,
    effect?: EventOutboxSessionEffect,
  ): Promise<boolean> {
    if (!shouldPersistEvent(event)) {
      clearEventPersistenceInternals(event);
      return false;
    }

    try {
      await this.deps.persistence.enqueueEvent(
        task.agentSessionId,
        event,
        effect,
        task.executionRegistration?.registrationId,
      );
      return true;
    } finally {
      clearEventPersistenceInternals(event);
    }
  }

  private async broadcastTransientEvent(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
  ): Promise<void> {
    // Production LOG_LEVEL=info still exposes dispatch/completion health, but a
    // process-wide window prevents streaming deltas from writing two log lines
    // per event.
    this.transientEventLogAggregator.recordDispatch(task.agentSessionId);
    try {
      await this.deps.broadcaster.emitEventEnvelope(task.agentSessionId, event);
      this.transientEventLogAggregator.recordCompleted(task.agentSessionId);
    } catch (err) {
      this.transientEventLogAggregator.recordFailed(task.agentSessionId);
      this.deps.logger.warn(
        { err, sessionId: task.agentSessionId, eventType },
        "emitEventEnvelope failed",
      );
    }
  }

  private async handleSideEffects(
    task: Task,
    event: SSEEventPayload,
    eventType: string,
    options?: EventSideEffectOptions,
  ): Promise<void> {
    try {
      if (options) {
        await this.deps.persistence.handleSideEffects(
          task.agentSessionId,
          event,
          task,
          options,
        );
      } else {
        await this.deps.persistence.handleSideEffects(
          task.agentSessionId,
          event,
          task,
        );
      }
    } catch (err) {
      this.deps.logger.warn(
        { err, sessionId: task.agentSessionId, eventType },
        "handleSideEffects threw",
      );
    }
  }

}
