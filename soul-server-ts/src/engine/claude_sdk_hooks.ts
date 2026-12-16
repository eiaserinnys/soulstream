import { randomUUID } from "node:crypto";
import { CLAUDE_COMPACT_INSTRUCTIONS } from "./claude_compact_instructions.js";

import type { Options as ClaudeSdkOptions, Query } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "pino";
import { asRecord } from "@soulstream/wire-schema/json-record";

import type { ClaudeClientEvent } from "./claude_client_event.js";
import { GENERIC_HOOK_EVENTS } from "./claude_sdk_constants.js";
import { type EventQueue } from "./claude_sdk_event_queue.js";
import { ClaudeSdkEventMapper } from "./claude_sdk_event_mapper.js";
import {
  asString,
} from "./claude_sdk_helpers.js";
import {
  makeCompactSystemReminder,
} from "./claude_sdk_prompt.js";
import { ClaudeRuntimeState } from "./claude_sdk_runtime_state.js";
import { makeInternalMcpFailureRecoveryHook } from "./internal_mcp_failure_recovery.js";
import type { InternalMcpTarget } from "./internal_mcp_readiness.js";
import { bashWaitBudgetDenial } from "./shell_rules/bash_wait_budget.js";
import { broadSearchDenial } from "./shell_rules/broad_search_denial.js";
import { detachedExecutionDenial } from "./shell_rules/detached_execution_denial.js";
import { inlinePythonDenial } from "./shell_rules/inline_python_denial.js";
import { processKillDenial } from "./shell_rules/process_kill_denial.js";
import { makeGenericHookEvents } from "./claude_sdk_tool_event_mapper.js";

export function buildClaudeSdkHooks(params: {
  output: EventQueue<ClaudeClientEvent>;
  systemPrompt: string[] | undefined;
  eventMapper: ClaudeSdkEventMapper;
  runtimeState: ClaudeRuntimeState;
  logger: Logger;
  getQuery?: () => Query | null;
  getInternalMcpTarget?: () => InternalMcpTarget | null;
}): NonNullable<ClaudeSdkOptions["hooks"]> {
  const { output, systemPrompt, eventMapper, runtimeState, logger } = params;
  const { getQuery = () => null, getInternalMcpTarget = () => null } = params;
  const compactSystemReminder = makeCompactSystemReminder(systemPrompt);
  const hooks: NonNullable<ClaudeSdkOptions["hooks"]> = {
    PreToolUse: [
      {
        matcher: "Agent",
        hooks: [
          async (input) => {
            const record = asRecord(input);
            eventMapper.recordHookToolScope(
              asString(record?.tool_use_id),
              asString(record?.agent_id),
            );
            eventMapper.rememberBackgroundAgentToolUse(
              asString(record?.tool_use_id),
              asRecord(record?.tool_input),
            );
            return {};
          },
        ],
      },
      {
        matcher: "Bash",
        hooks: [
          async (input) => {
            const record = asRecord(input);
            eventMapper.recordHookToolScope(
              asString(record?.tool_use_id),
              asString(record?.agent_id),
            );
            const toolInput = asRecord(record?.tool_input);
            const command = asString(toolInput?.command);
            const toolTimeoutMs = typeof toolInput?.timeout === "number" ? toolInput.timeout : undefined;
            const denial = command === undefined
              ? undefined
              : processKillDenial(command)
                ?? bashWaitBudgetDenial(command, toolTimeoutMs)
                ?? broadSearchDenial(command)
                ?? inlinePythonDenial(command)
                ?? detachedExecutionDenial(command);
            if (denial) {
              return {
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  permissionDecision: "deny",
                  permissionDecisionReason: denial,
                },
              };
            }
            // Claude Code는 heredoc이나 here-string이 든 명령에는 `< /dev/null`을 붙이지 않아,
            // 셸 표준입력이 닫히지 않는 소켓으로 남고 그것을 읽는 명령이 시간 제한까지 멈춘다.
            if (!command?.includes("<<")) return {};
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                updatedInput: { ...toolInput, command: `exec </dev/null\n${command}` },
              },
            };
          },
        ],
      },
    ],
    PreCompact: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            const trigger = asString(record?.trigger) ?? "auto";
            eventMapper.recordCompactHookTrigger(trigger);
            eventMapper.recordTranscriptPath(asString(record?.transcript_path));
            return { systemMessage: CLAUDE_COMPACT_INSTRUCTIONS };
          },
        ],
      },
    ],
    SubagentStart: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            for (const event of eventMapper.makeSubagentStartEvents(
              asString(record?.agent_id),
              asString(record?.agent_type),
            )) {
              output.push(event);
            }
            return {};
          },
        ],
      },
    ],
    SubagentStop: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            for (const event of eventMapper.makeSubagentStopEvents(asString(record?.agent_id))) {
              output.push(event);
            }
            return {};
          },
        ],
      },
    ],
    TaskCreated: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            const taskId = asString(record?.task_id);
            const subject = asString(record?.task_subject);
            if (!taskId || !subject) return {};
            eventMapper.recordHookTaskScope(taskId, asString(record?.agent_id));
            runtimeState.setTaskStatus(taskId, "pending");
            if (!eventMapper.isParentTaskEligible(taskId)) return {};
            output.push({
              type: "claude_runtime_task_created",
              taskId,
              subject,
              ...(asString(record?.session_id) !== undefined
                ? { sessionId: asString(record?.session_id) }
                : {}),
              ...(asString(record?.task_description) !== undefined
                ? { description: asString(record?.task_description) }
                : {}),
              ...(asString(record?.teammate_name) !== undefined
                ? { teammateName: asString(record?.teammate_name) }
                : {}),
              ...(asString(record?.team_name) !== undefined
                ? { teamName: asString(record?.team_name) }
                : {}),
            });
            return {};
          },
        ],
      },
    ],
    TaskCompleted: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            const taskId = asString(record?.task_id);
            const subject = asString(record?.task_subject);
            if (!taskId || !subject) return {};
            eventMapper.recordHookTaskScope(taskId, asString(record?.agent_id));
            runtimeState.setTaskStatus(taskId, "completed");
            if (!eventMapper.isParentTaskEligible(taskId)) return {};
            output.push({
              type: "claude_runtime_task_completed",
              taskId,
              subject,
              ...(asString(record?.session_id) !== undefined
                ? { sessionId: asString(record?.session_id) }
                : {}),
              ...(asString(record?.task_description) !== undefined
                ? { description: asString(record?.task_description) }
                : {}),
              ...(asString(record?.teammate_name) !== undefined
                ? { teammateName: asString(record?.teammate_name) }
                : {}),
              ...(asString(record?.team_name) !== undefined
                ? { teamName: asString(record?.team_name) }
                : {}),
            });
            return {};
          },
        ],
      },
    ],
    Notification: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            const title = asString(record?.title) ?? "";
            const message = asString(record?.message) ?? "";
            const notificationType = asString(record?.notification_type) ?? "";
            output.push({
              type: "debug",
              message: `[${notificationType}] ${title}: ${message}`,
            });
            if (message || title) {
              output.push({
                type: "claude_runtime_notification",
                notificationId: asString(record?.uuid) ?? randomUUID(),
                source: "hook",
                message: message || title,
                ...(title ? { title } : {}),
                ...(notificationType ? { notificationType } : {}),
                ...(asString(record?.session_id) !== undefined
                  ? { sessionId: asString(record?.session_id) }
                  : {}),
              });
            }
            return {};
          },
        ],
      },
    ],
    Stop: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            logger.info(
              {
                stopHookActive: record?.stop_hook_active,
                hasLastAssistantMessage: typeof record?.last_assistant_message === "string",
              },
              "Claude Stop hook fired",
            );
            eventMapper.recordTranscriptPath(asString(record?.transcript_path));
            return {};
          },
        ],
      },
    ],
  };
  for (const hookEventName of GENERIC_HOOK_EVENTS) {
    hooks[hookEventName] = [
      {
        hooks: [
          async (input, toolUseID) => {
            eventMapper.recordTranscriptPath(
              asString(asRecord(input)?.transcript_path),
            );
            for (const event of makeGenericHookEvents(hookEventName, input, toolUseID)) {
              output.push(event);
            }
            return {};
          },
        ],
      },
    ];
  }
  hooks.PostToolUseFailure = [
    ...(hooks.PostToolUseFailure ?? []),
    {
      hooks: [makeInternalMcpFailureRecoveryHook({ getQuery, getTarget: getInternalMcpTarget, logger })],
      timeout: 120,
    },
  ];
  if (compactSystemReminder) {
    hooks.SessionStart = [
      {
        matcher: "compact",
        hooks: [
          async (input) => {
            const record = asRecord(input);
            if (asString(record?.source) !== "compact") {
              return {};
            }
            return {
              hookSpecificOutput: {
                hookEventName: "SessionStart",
                additionalContext: compactSystemReminder,
              },
            };
          },
        ],
      },
    ];
  }
  return hooks;
}
