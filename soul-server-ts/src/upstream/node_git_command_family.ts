import {
  dispatchErrorFrom,
  runCommand,
  type CommandHandler,
  type CommandHandlerMap,
  type SendFn,
} from "./command_family.js";
import {
  NodeGitCommandError,
  type NodeGitCommand,
  type NodeGitCommands,
} from "./node_git_commands.js";

interface NodeGitCommandFamilyDeps {
  send: SendFn;
  nodeGitCommands: NodeGitCommands;
}

export function createNodeGitCommandFamily(deps: NodeGitCommandFamilyDeps): CommandHandlerMap {
  const convert = dispatchErrorFrom(NodeGitCommandError);
  const handle: CommandHandler = (cmd) =>
    runCommand(deps.send, cmd, "always", () => deps.nodeGitCommands.handle(cmd as NodeGitCommand), convert);
  return {
    node_git_status: handle,
    node_git_identity_set: handle,
    node_git_ssh_key_create: handle,
    node_git_ssh_check: handle,
    node_git_clone_start: handle,
    node_git_clone_status: handle,
  };
}
