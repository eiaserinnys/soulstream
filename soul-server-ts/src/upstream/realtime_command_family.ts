import type { RealtimeAckType } from "./realtime_ack.js";
import {
  runCommand,
  type CommandHandlerMap,
  type CommandLike,
  type SendFn,
} from "./command_family.js";
import {
  RealtimeCommandError,
  RealtimeCommands,
  type RealtimeCreateCallCommand,
  type RealtimeEventCommand,
  type RealtimeResolveToolApprovalCommand,
} from "./realtime_commands.js";

interface RealtimeCommandFamilyDeps {
  send: SendFn;
  realtimeCommands: RealtimeCommands;
}

export class RealtimeCommandDispatchError extends Error {
  constructor(
    readonly ackType: RealtimeAckType,
    readonly requestId: string,
    readonly agentSessionId: string,
    message: string,
  ) {
    super(message);
    this.name = "RealtimeCommandDispatchError";
  }
}

export function createRealtimeCommandFamily(
  deps: RealtimeCommandFamilyDeps,
): CommandHandlerMap {
  const commands = deps.realtimeCommands;
  const calls: Record<string, (cmd: CommandLike) => Promise<unknown>> = {
    realtime_create_call: (cmd) => commands.createCall(cmd as RealtimeCreateCallCommand),
    realtime_event: (cmd) => commands.relayEvent(cmd as RealtimeEventCommand),
    realtime_resolve_tool_approval: (cmd) =>
      commands.resolveToolApproval(cmd as RealtimeResolveToolApprovalCommand),
  };
  return Object.fromEntries(
    Object.entries(calls).map(([type, call]) => [
      type,
      (cmd: CommandLike) =>
        runCommand(deps.send, cmd, "ifPresent", () => call(cmd), (err) =>
          err instanceof RealtimeCommandError
            ? new RealtimeCommandDispatchError(err.ackType, err.requestId, err.agentSessionId, err.message)
            : undefined),
    ]),
  );
}
