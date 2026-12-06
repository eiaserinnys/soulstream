import type { CommandHandlerMap, SendFn } from "./command_family.js";
import type { ContextPreviewCommands } from "./context_preview_commands.js";

export function createContextPreviewCommandFamily(deps: { send: SendFn; commands: ContextPreviewCommands }): CommandHandlerMap {
  return {
    preview_agent_context: async (cmd) => { await deps.send(await deps.commands.preview(cmd)); },
  };
}
