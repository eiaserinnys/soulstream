import {
  dispatchErrorFrom,
  runCommand,
  type CommandHandler,
  type CommandHandlerMap,
  type SendFn,
} from "./command_family.js";
import {
  AgentLoginCommandError,
  AgentLoginCommands,
  type AgentLoginCommand,
} from "./agent_login_commands.js";
import {
  ClaudeAuthCommandError,
  ClaudeAuthCommands,
  type ClaudeAuthCommand,
} from "./claude_auth_commands.js";
import {
  ProviderUsageCommandError,
  ProviderUsageCommands,
  type ProviderUsageCommand,
} from "./provider_usage_commands.js";

interface AuthCommandFamilyDeps {
  send: SendFn;
  claudeAuthCommands: ClaudeAuthCommands;
  agentLoginCommands: AgentLoginCommands;
  providerUsageCommands: ProviderUsageCommands;
}

const CLAUDE_AUTH_TYPES = [
  "claude_auth_status", "claude_auth_set_token", "claude_auth_delete_token", "claude_auth_get_usage",
  "claude_auth_get_profile", "claude_auth_accounts_list", "claude_auth_account_update",
  "claude_auth_account_delete", "claude_auth_login_start", "claude_auth_login_status",
  "claude_auth_login_submit_code", "claude_auth_login_cancel",
];
const AGENT_LOGIN_TYPES = ["agent_login_start", "agent_login_status", "agent_login_submit_code", "agent_login_cancel"];

export function createAuthCommandFamily(
  deps: AuthCommandFamilyDeps,
): CommandHandlerMap {
  const claudeAuth: CommandHandler = (cmd) =>
    runCommand(deps.send, cmd, "ifPresent",
      () => deps.claudeAuthCommands.handle(cmd as ClaudeAuthCommand),
      dispatchErrorFrom(ClaudeAuthCommandError, true));
  const agentLogin: CommandHandler = (cmd) =>
    runCommand(deps.send, cmd, "always",
      () => deps.agentLoginCommands.handle(cmd as AgentLoginCommand),
      dispatchErrorFrom(AgentLoginCommandError, true));
  const providerUsage: CommandHandler = (cmd) =>
    runCommand(deps.send, cmd, "always",
      () => deps.providerUsageCommands.handle(cmd as ProviderUsageCommand),
      dispatchErrorFrom(ProviderUsageCommandError));
  return {
    ...Object.fromEntries(CLAUDE_AUTH_TYPES.map((type) => [type, claudeAuth])),
    ...Object.fromEntries(AGENT_LOGIN_TYPES.map((type) => [type, agentLogin])),
    claude_central_pool_sync: claudeAuth,
    provider_usage_get: providerUsage,
  };
}
