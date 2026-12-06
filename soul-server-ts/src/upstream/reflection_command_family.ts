import {
  commandRequestId,
  dispatchErrorFrom,
  runCommand,
  type CommandHandlerMap,
  type SendFn,
} from "./command_family.js";
import {
  ReflectionCommandError,
  ReflectionCommands,
} from "./reflection_commands.js";

interface ReflectionCommandFamilyDeps {
  send: SendFn;
  reflectionCommands: ReflectionCommands;
}

export function createReflectionCommandFamily(
  deps: ReflectionCommandFamilyDeps,
): CommandHandlerMap {
  return {
    reflect_brief: (cmd) =>
      runCommand(
        deps.send,
        cmd,
        "always",
        () => deps.reflectionCommands.reflectBrief({ requestId: commandRequestId(cmd) }),
        dispatchErrorFrom(ReflectionCommandError),
      ),
  };
}
