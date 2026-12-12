import type { Logger } from "pino";

import {
  commandTraceFields,
  CommandDispatchError,
  runCommand,
  type CommandHandlerMap,
  type CommandLike,
  type SendFn,
} from "./command_family.js";
import {
  ClaudeRuntimeCommandError,
  ClaudeRuntimeCommands,
  type ClaudeRuntimeBackgroundTasksCommand,
  type ClaudeRuntimeDeleteScheduleCommand,
  type ClaudeRuntimeListSchedulesCommand,
  type ClaudeRuntimeListTasksCommand,
  type ClaudeRuntimeStopTaskCommand,
  type ClaudeRuntimeTaskOutputCommand,
} from "./claude_runtime_commands.js";

interface ClaudeRuntimeCommandFamilyDeps {
  send: SendFn;
  logger: Pick<Logger, "error">;
  claudeRuntimeCommands: ClaudeRuntimeCommands;
}

export function createClaudeRuntimeCommandFamily(
  deps: ClaudeRuntimeCommandFamilyDeps,
): CommandHandlerMap {
  const commands = deps.claudeRuntimeCommands;
  const calls: Record<string, (cmd: CommandLike) => Promise<Record<string, unknown>>> = {
    claude_runtime_list_tasks: (cmd) => commands.listTasks(cmd as ClaudeRuntimeListTasksCommand),
    claude_runtime_task_output: (cmd) => commands.taskOutput(cmd as ClaudeRuntimeTaskOutputCommand),
    claude_runtime_stop_task: (cmd) => commands.stopTask(cmd as ClaudeRuntimeStopTaskCommand),
    claude_runtime_background_tasks: (cmd) =>
      commands.backgroundTasks(cmd as ClaudeRuntimeBackgroundTasksCommand),
    claude_runtime_list_schedules: (cmd) =>
      commands.listSchedules(cmd as ClaudeRuntimeListSchedulesCommand),
    claude_runtime_delete_schedule: (cmd) =>
      commands.deleteSchedule(cmd as ClaudeRuntimeDeleteScheduleCommand),
  };
  return Object.fromEntries(
    Object.entries(calls).map(([type, call]) => [
      type,
      (cmd: CommandLike) =>
        runCommand(deps.send, cmd, "always", () => call(cmd), (err) => {
          if (!(err instanceof ClaudeRuntimeCommandError)) return undefined;
          deps.logger.error(
            { ...commandTraceFields(cmd), error: err.message },
            "Claude runtime command rejected",
          );
          return new CommandDispatchError(err.message);
        }),
    ]),
  );
}
