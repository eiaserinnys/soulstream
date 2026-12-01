import { randomUUID } from "node:crypto";

import type { HookCallbackMatcher, Options as ClaudeSdkOptions } from "@anthropic-ai/claude-agent-sdk";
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
import { makeGenericHookEvents } from "./claude_sdk_tool_event_mapper.js";
import { checkAtomToolPolicy } from "../context/atom_tool_policy.js";

export function buildClaudeSdkHooks(params: {
  output: EventQueue<ClaudeClientEvent>;
  systemPrompt: string[] | undefined;
  eventMapper: ClaudeSdkEventMapper;
  runtimeState: ClaudeRuntimeState;
  logger: Logger;
  toolPolicyAtomNodeId?: string;
}): NonNullable<ClaudeSdkOptions["hooks"]> {
  const { output, systemPrompt, eventMapper, runtimeState, logger, toolPolicyAtomNodeId } = params;
  const compactSystemReminder = makeCompactSystemReminder(systemPrompt);
  const hooks: NonNullable<ClaudeSdkOptions["hooks"]> = {
    PreToolUse: [
      ...(toolPolicyAtomNodeId ? [{
        hooks: [async (input) => {
          if (input.hook_event_name !== "PreToolUse") return {};
          const toolName = input.tool_name;
          const command = toolName === "Bash" || toolName === "Monitor"
            ? asString(asRecord(input.tool_input)?.command) : undefined;
          const reason = await checkAtomToolPolicy(toolPolicyAtomNodeId, process.env, { toolName, command });
          return reason ? {
            hookSpecificOutput: {
              hookEventName: "PreToolUse" as const,
              permissionDecision: "deny" as const,
              permissionDecisionReason: reason,
            },
          } : {};
        }],
      } satisfies HookCallbackMatcher] : []),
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
            return {};
          },
        ],
      },
    ],
    ...(toolPolicyAtomNodeId ? {
      UserPromptSubmit: [{
        hooks: [async () => {
          const reason = await checkAtomToolPolicy(toolPolicyAtomNodeId, process.env);
          return reason ? { decision: "block" as const, reason } : {};
        }],
      }],
    } : {}),
    PreCompact: [
      {
        hooks: [
          async (input) => {
            const record = asRecord(input);
            const trigger = asString(record?.trigger) ?? "auto";
            eventMapper.recordCompactHookTrigger(trigger);
            eventMapper.recordTranscriptPath(asString(record?.transcript_path));
            return {};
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
      ...(hooks[hookEventName] ?? []),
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
