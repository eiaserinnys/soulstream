import { randomUUID } from "node:crypto";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { asRecord } from "@soulstream/wire-schema/json-record";

import type { ClaudeClientEvent } from "./claude_client_event.js";
import { attachClaudeBackgroundProvenance } from "./claude_background_provenance.js";
import {
  attachClaudeRuntimeSdkSession,
  attachClaudeToolResultEnvelope,
  copyClaudeSdkEventMetadata,
  fallbackClaudeSdkMessageIdentity,
  runtimeTaskId,
} from "./claude_sdk_event_metadata.js";
import {
  ClaudeParentIngressScopeTracker,
  mapClaudeBackgroundBashTaskFromToolResult,
  mapClaudeBackgroundTaskMembership,
} from "./claude_sdk_background_membership_mapper.js";
import { mapClaudeSystemMessage } from "./claude_sdk_system_event_mapper.js";
import {
  coerceResetsAt,
  hasPositiveIterationUsage,
  mapClaudeResultMessage,
  messageContent,
  userMessageText,
} from "./claude_sdk_event_mapper_helpers.js";
import { makeModeEventsFromToolUse } from "./claude_sdk_tool_event_mapper.js";
import {
  asNumber,
  asString,
} from "./claude_sdk_helpers.js";
import { ClaudeRuntimeState } from "./claude_sdk_runtime_state.js";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";

/** Latest catalogue snapshot, read once per terminal result message. */
export type ModelCatalogGetter = () => ModelCatalogConfig;

const CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE = "claude/stream_event";
const CLAUDE_LIVE_FINAL_RAW_EVENT_TYPE = "claude/assistant_message";

export class ClaudeSdkEventMapper {
  private readonly runtimeState: ClaudeRuntimeState;
  private readonly toolNamesById = new Map<string, string>();
  private readonly pendingLiveTextItemIds: string[] = [];
  private readonly liveTextItemIdByIndex = new Map<number, string>();
  private readonly parentIngressScopes = new ClaudeParentIngressScopeTracker();
  private readonly emittedToolResultIds = new Set<string>();
  private readonly interceptedScheduleToolUseIds = new Set<string>();
  private readonly backgroundAgentToolUseIds = new Set<string>();
  private readonly backgroundAgentTaskIds = new Set<string>();
  private readonly emittedSubagentStartIds = new Set<string>();
  private readonly emittedSubagentStopIds = new Set<string>();
  private readonly pendingCompactHookTriggers: string[] = [];
  private compactHookEventCount = 0;
  private latestIterationUsage: unknown;
  private firstIterationUsage: unknown;
  private latestIterationModel: string | undefined;
  private currentSdkSessionId: string | undefined;
  private transcriptPath: string | undefined;
  private turnFirstAssistantUuid: string | undefined;
  private turnLastAssistantUuid: string | undefined;

  constructor(
    runtimeState: ClaudeRuntimeState,
    private readonly getModelCatalog?: ModelCatalogGetter,
  ) {
    this.runtimeState = runtimeState;
  }

  clearPerRunState(): void {
    this.toolNamesById.clear();
    this.pendingLiveTextItemIds.length = 0;
    this.liveTextItemIdByIndex.clear();
    this.parentIngressScopes.clear();
    this.emittedToolResultIds.clear();
    this.emittedSubagentStartIds.clear();
    this.emittedSubagentStopIds.clear();
    this.interceptedScheduleToolUseIds.clear();
    this.backgroundAgentToolUseIds.clear();
    this.backgroundAgentTaskIds.clear();
    this.pendingCompactHookTriggers.length = 0;
    this.compactHookEventCount = 0;
    this.latestIterationUsage = undefined;
    this.firstIterationUsage = undefined;
    this.latestIterationModel = undefined;
    this.currentSdkSessionId = undefined;
    this.turnFirstAssistantUuid = undefined;
    this.turnLastAssistantUuid = undefined;
  }

  recordTranscriptPath(path: string | undefined): void {
    if (path) this.transcriptPath = path;
  }

  getCompactHookEventCount(): number {
    return this.compactHookEventCount;
  }

  recordCompactHookTrigger(trigger: string): void {
    this.compactHookEventCount += 1;
    this.pendingCompactHookTriggers.push(trigger);
  }

  markInterceptedScheduleToolUse(toolUseId: string): void {
    this.interceptedScheduleToolUseIds.add(toolUseId);
  }

  recordHookToolScope(toolUseId: string | undefined, agentId: string | undefined): void {
    this.parentIngressScopes.recordHookToolScope(toolUseId, agentId);
  }

  recordHookTaskScope(taskId: string, agentId: string | undefined): void {
    this.parentIngressScopes.recordHookTaskScope(taskId, agentId);
  }

  isParentTaskEligible(taskId: string): boolean {
    return this.parentIngressScopes.isParentTaskEligible(taskId);
  }

  mapSdkMessage(message: SDKMessage): ClaudeClientEvent[] {
    const msg = asRecord(message);
    if (!msg) return [];

    let events: ClaudeClientEvent[];
    switch (msg.type) {
      case "system":
        return this.mapSystemMessage(msg);
      case "assistant":
        events = this.mapAssistantMessage(msg);
        break;
      case "user":
        events = this.mapUserMessage(msg);
        break;
      case "result":
        return this.mapResultMessage(msg);
      case "prompt_suggestion":
        events = this.mapPromptSuggestion(msg);
        break;
      case "rate_limit_event":
        return this.mapRateLimit(msg);
      case "stream_event":
        return this.mapStreamEvent(msg);
      default:
        return [];
    }
    return this.withSdkMessageDedupe(events, msg);
  }

  mapStreamEvent(message: Record<string, unknown>): ClaudeClientEvent[] {
    if (typeof message.parent_tool_use_id === "string") return [];
    const event = asRecord(message.event);
    const eventType = asString(event?.type);
    if (!event || !eventType) return [];
    switch (eventType) {
      case "message_start":
        this.liveTextItemIdByIndex.clear();
        return [];
      case "content_block_start": {
        const index = asNumber(event.index);
        if (index !== undefined) this.liveTextItemIdByIndex.delete(index);
        return [];
      }
      case "message_stop":
        this.liveTextItemIdByIndex.clear();
        return [];
      case "content_block_delta": {
        const index = asNumber(event.index);
        const delta = asRecord(event.delta);
        if (index === undefined || !delta || asString(delta.type) !== "text_delta") return [];
        const text = asString(delta.text);
        if (!text) return [];
        let itemId = this.liveTextItemIdByIndex.get(index);
        const events: ClaudeClientEvent[] = [];
        if (itemId === undefined) {
          itemId = randomUUID();
          this.liveTextItemIdByIndex.set(index, itemId);
          this.pendingLiveTextItemIds.push(itemId);
          events.push({
            type: "text_start",
            itemId,
            rawEventType: CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE,
          });
        }
        events.push({
          type: "text_delta",
          itemId,
          rawEventType: CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE,
          text,
        });
        return events;
      }
      default:
        return [];
    }
  }

  mapSystemMessage(message: Record<string, unknown>): ClaudeClientEvent[] {
    if (asString(message.subtype) === "init") {
      this.currentSdkSessionId = asString(message.session_id);
    }
    if (asString(message.subtype) === "background_tasks_changed") {
      return attachClaudeRuntimeSdkSession(
        mapClaudeBackgroundTaskMembership(message, this.runtimeState, {
          linkTaskToTool: (taskId, toolUseId) =>
            this.parentIngressScopes.linkTaskToTool(taskId, toolUseId),
          isParentTaskEligible: (taskId) => this.isParentTaskEligible(taskId),
        }),
        this.currentSdkSessionId,
      );
    }
    const events = mapClaudeSystemMessage(message, {
      runtimeState: this.runtimeState,
      isBackgroundAgentToolUse: (toolUseId) => this.backgroundAgentToolUseIds.has(toolUseId),
      rememberBackgroundAgentTask: (taskId) => this.backgroundAgentTaskIds.add(taskId),
      isBackgroundAgentTask: (taskId) => this.backgroundAgentTaskIds.has(taskId),
      hasInterceptedScheduleToolUse: (toolUseId) => this.interceptedScheduleToolUseIds.has(toolUseId),
      consumePendingCompactHookTrigger: (trigger) => this.consumePendingCompactHookTrigger(trigger),
      makeSubagentStartEvents: (agentId, agentType) =>
        this.makeSubagentStartEvents(agentId, agentType),
      makeSubagentStopEvents: (agentId) => this.makeSubagentStopEvents(agentId),
      linkTaskToTool: (taskId, toolUseId) =>
        this.parentIngressScopes.linkTaskToTool(taskId, toolUseId),
      isParentTaskEligible: (taskId) => this.isParentTaskEligible(taskId),
      resolveForegroundAgentToolUseId: (taskId, messageToolUseId) =>
        this.resolveForegroundAgentToolUseId(taskId, messageToolUseId),
    });
    for (const event of events) {
      const taskId = runtimeTaskId(event);
      if (!taskId) continue;
      if (
        event.type === "claude_runtime_task_updated" &&
        event.patch.is_backgrounded === true
      ) {
        this.runtimeState.markBackgroundTask(taskId);
      }
      if (this.runtimeState.hasBackgroundProvenance(taskId)) {
        attachClaudeBackgroundProvenance(event, "sdk_membership");
      }
    }
    return attachClaudeRuntimeSdkSession(events, this.currentSdkSessionId);
  }

  mapAssistantMessage(message: Record<string, unknown>): ClaudeClientEvent[] {
    const events: ClaudeClientEvent[] = [];
    const nestedMessage = asRecord(message.message);
    const isTopLevel = typeof message.parent_tool_use_id !== "string";
    if (isTopLevel) {
      const usage = nestedMessage?.usage;
      if (usage !== undefined && hasPositiveIterationUsage(usage)) {
        this.firstIterationUsage ??= usage;
        this.latestIterationUsage = usage;
      }
      const model = asString(nestedMessage?.model) ?? asString(message.model);
      if (model !== undefined) this.latestIterationModel = model;
      const uuid = asString(message.uuid);
      if (uuid !== undefined) {
        this.turnFirstAssistantUuid ??= uuid;
        this.turnLastAssistantUuid = uuid;
      }
    }
    const error = asString(message.error);
    if (error) {
      // Python `message_processor._handle_assistant_message` L172-187 정합:
      // AssistantMessage.error는 별 `assistant_error` 이벤트로 발행하여 dashboard가
      // authentication_failed / billing_error / rate_limit 등을 구분 표시 가능.
      // 기존 generic `error{fatal:false}` 패스는 *완전 교체* — permission_denied 분기
      // (mapSystemMessage L394-403)는 별 카테고리라 그대로 유지.
      const nested = asRecord(message.message);
      const model = asString(message.model) ?? asString(nested?.model);
      const messageId = asString(message.message_id) ?? asString(nested?.id);
      events.push({
        type: "assistant_error",
        errorType: error,
        ...(model !== undefined ? { model } : {}),
        ...(messageId !== undefined ? { messageId } : {}),
      });
    }

    const content = messageContent(message);
    for (const block of content) {
      const record = asRecord(block);
      if (!record) continue;

      if (record.type === "text") {
        const text = asString(record.text);
        if (text) {
          const liveItemId = isTopLevel ? this.pendingLiveTextItemIds.shift() : undefined;
          if (liveItemId !== undefined) {
            events.push({
              type: "text",
              text,
              itemId: liveItemId,
              rawEventType: CLAUDE_LIVE_FINAL_RAW_EVENT_TYPE,
              finalForLiveStream: true,
            });
            events.push({
              type: "text_end",
              itemId: liveItemId,
              rawEventType: CLAUDE_LIVE_FINAL_RAW_EVENT_TYPE,
            });
          } else {
            events.push({ type: "text", text });
          }
        }
        continue;
      }
      if (record.type === "thinking") {
        const thinking = asString(record.thinking);
        if (thinking) {
          events.push({
            type: "thinking",
            thinking,
            ...(asString(record.signature) ? { signature: asString(record.signature) } : {}),
          });
        }
        continue;
      }
      if (record.type === "tool_use") {
        const toolUseId = asString(record.id) ?? null;
        const parentToolUseId = asString(message.parent_tool_use_id);
        const toolName = asString(record.name) ?? "tool";
        if (toolUseId) this.toolNamesById.set(toolUseId, toolName);
        if (toolUseId) this.parentIngressScopes.recordMessageToolScope(toolUseId, message);
        const toolInput = asRecord(record.input) ?? {};
        if (toolName === "Agent") this.rememberBackgroundAgentToolUse(toolUseId, toolInput);
        events.push({
          type: "tool_start",
          toolName,
          toolInput,
          toolUseId,
          ...(parentToolUseId ? { parentToolUseId } : {}),
        });
        events.push(...makeModeEventsFromToolUse(toolName, toolUseId, toolInput));
      }
    }

    return events;
  }

  mapUserMessage(message: Record<string, unknown>): ClaudeClientEvent[] {
    const events: ClaudeClientEvent[] = [];
    const remoteTrigger = this.mapRemoteOriginUserMessage(message);
    if (remoteTrigger) events.push(remoteTrigger);
    const content = messageContent(message);
    for (const block of content) {
      const record = asRecord(block);
      if (!record || record.type !== "tool_result") continue;

      const toolUseId = asString(record.tool_use_id) ?? null;
      if (toolUseId) this.parentIngressScopes.recordMessageToolScope(toolUseId, message);
      if (toolUseId && this.interceptedScheduleToolUseIds.has(toolUseId)) continue;
      if (toolUseId && this.emittedToolResultIds.has(toolUseId)) continue;
      if (toolUseId) this.emittedToolResultIds.add(toolUseId);
      const toolName = toolUseId ? this.toolNamesById.get(toolUseId) : undefined;
      const resultEvent: ClaudeClientEvent = {
        type: "tool_result",
        ...(toolName !== undefined ? { toolName } : {}),
        toolUseId,
        result: record.content,
        isError: Boolean(record.is_error),
      };
      attachClaudeToolResultEnvelope(resultEvent, message);
      events.push(resultEvent);
      events.push(
        ...mapClaudeBackgroundBashTaskFromToolResult(
          { toolName, toolUseId, content: [record.content, message.tool_use_result] },
          this.runtimeState,
          this.parentIngressScopes,
        ),
      );
    }
    return events;
  }

  mapResultMessage(message: Record<string, unknown>): ClaudeClientEvent[] {
    const closingEvents = this.closeOpenLiveTextBlocks();
    const events = mapClaudeResultMessage(message, {
      latestIterationModel: this.latestIterationModel,
      firstIterationUsage: this.firstIterationUsage,
      latestIterationUsage: this.latestIterationUsage,
      transcriptPath: this.transcriptPath,
      turnFirstAssistantUuid: this.turnFirstAssistantUuid,
      turnLastAssistantUuid: this.turnLastAssistantUuid,
      ...(this.getModelCatalog ? { catalog: this.getModelCatalog() } : {}),
      withSdkMessageDedupe: (mappedEvents, mappedMessage) =>
        this.withSdkMessageDedupe(mappedEvents, mappedMessage),
    });
    this.latestIterationUsage = undefined;
    this.firstIterationUsage = undefined;
    this.latestIterationModel = undefined;
    this.turnFirstAssistantUuid = undefined;
    this.turnLastAssistantUuid = undefined;
    return [...closingEvents, ...events];
  }

  private closeOpenLiveTextBlocks(): ClaudeClientEvent[] {
    const closing = this.pendingLiveTextItemIds.map((itemId): ClaudeClientEvent => ({
      type: "text_end",
      itemId,
      rawEventType: CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE,
    }));
    this.pendingLiveTextItemIds.length = 0;
    this.liveTextItemIdByIndex.clear();
    return closing;
  }

  mapPromptSuggestion(message: Record<string, unknown>): ClaudeClientEvent[] {
    const text = asString(message.suggestion)?.trim();
    return text ? [{ type: "prompt_suggestion", text }] : [];
  }

  mapRateLimit(message: Record<string, unknown>): ClaudeClientEvent[] {
    const info = asRecord(message.rate_limit_info);
    if (!info) return [];
    // Defensive parser — SDK 0.2.x 타입은 camelCase(resetsAt/rateLimitType)이나
    // Python wire 또는 fixture에서 snake_case가 들어올 수 있음. ISO string도 그대로 수용.
    const resetsAtRaw = info.resetsAt ?? info.resets_at;
    const status = asString(info.status);
    const resetsAt = coerceResetsAt(resetsAtRaw);
    const rateLimitTypeRaw = asString(info.rateLimitType) ?? asString(info.rate_limit_type);
    const utilization = asNumber(info.utilization);
    return [
      {
        type: "rate_limit",
        ...(status !== undefined ? { status } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(rateLimitTypeRaw !== undefined ? { rateLimitType: rateLimitTypeRaw } : {}),
        ...(utilization !== undefined ? { utilization } : {}),
      },
    ];
  }

  makeSubagentStartEvents(
    agentId: string | undefined,
    agentType: string | undefined,
  ): ClaudeClientEvent[] {
    if (this.isBackgroundAgentIdentifier(agentId)) return [];
    if (!agentId || this.emittedSubagentStartIds.has(agentId)) return [];
    this.emittedSubagentStartIds.add(agentId);
    return [
      {
        type: "subagent_start",
        agentId,
        agentType: agentType ?? "task",
      },
    ];
  }

  makeSubagentStopEvents(agentId: string | undefined): ClaudeClientEvent[] {
    if (this.isBackgroundAgentIdentifier(agentId)) return [];
    if (!agentId || this.emittedSubagentStopIds.has(agentId)) return [];
    this.emittedSubagentStopIds.add(agentId);
    return [{ type: "subagent_stop", agentId }];
  }

  rememberBackgroundAgentToolUse(
    toolUseId: string | undefined | null,
    toolInput: Record<string, unknown> | undefined,
  ): void {
    if (toolUseId && toolInput?.run_in_background === true) {
      this.backgroundAgentToolUseIds.add(toolUseId);
    }
  }

  resolveForegroundAgentToolUseId(
    taskId: string | undefined,
    messageToolUseId: string | undefined,
  ): string | undefined {
    const toolUseId = messageToolUseId
      ?? (taskId ? this.parentIngressScopes.getTaskToolUseId(taskId) : undefined);
    if (!toolUseId) return undefined;
    if (this.toolNamesById.get(toolUseId) !== "Agent") return undefined;
    if (!this.parentIngressScopes.isTopLevelToolUse(toolUseId)) return undefined;
    if (this.emittedToolResultIds.has(toolUseId)) return undefined;
    if (this.backgroundAgentToolUseIds.has(toolUseId)) return undefined;
    if (
      taskId
      && (this.backgroundAgentTaskIds.has(taskId)
        || this.runtimeState.hasBackgroundProvenance(taskId))
    ) {
      return undefined;
    }
    return toolUseId;
  }

  private mapRemoteOriginUserMessage(message: Record<string, unknown>): ClaudeClientEvent | null {
    const origin = asRecord(message.origin);
    const kind = asString(origin?.kind);
    if (!origin || !kind || kind === "human") return null;
    const prompt = userMessageText(message);
    return {
      type: "claude_runtime_remote_trigger",
      triggerId: asString(message.uuid) ?? randomUUID(),
      source: "message_origin",
      ...(asString(message.session_id) !== undefined
        ? { sessionId: asString(message.session_id) }
        : {}),
      originKind: kind,
      ...(asString(origin.from) !== undefined ? { originFrom: asString(origin.from) } : {}),
      ...(asString(origin.name) !== undefined ? { originName: asString(origin.name) } : {}),
      ...(asString(origin.server) !== undefined ? { originServer: asString(origin.server) } : {}),
      ...(asString(message.priority) !== undefined ? { priority: asString(message.priority) } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
    };
  }

  private isBackgroundAgentIdentifier(agentId: string | undefined): boolean {
    return !!agentId && (
      this.backgroundAgentTaskIds.has(agentId) ||
      this.backgroundAgentToolUseIds.has(agentId)
    );
  }

  private consumePendingCompactHookTrigger(trigger: string): boolean {
    const index = this.pendingCompactHookTriggers.indexOf(trigger);
    if (index === -1) return false;
    this.pendingCompactHookTriggers.splice(index, 1);
    return true;
  }

  private withSdkMessageDedupe(
    events: ClaudeClientEvent[],
    message: Record<string, unknown>,
  ): ClaudeClientEvent[] {
    const messageType = asString(message.type) ?? "message";
    const identity =
      asString(message.uuid) ??
      asString(message.message_id) ??
      asString(asRecord(message.message)?.id) ??
      fallbackClaudeSdkMessageIdentity(message);
    return events.map((event, index) => {
      const copied = {
        ...event,
        sdkDedupeKey: `claude-sdk:${messageType}:${identity}:${index}`,
      } as unknown as ClaudeClientEvent;
      return copyClaudeSdkEventMetadata(event, copied, this.currentSdkSessionId);
    });
  }
}
