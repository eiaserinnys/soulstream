import {
  type ControlCommandType,
} from "@soulstream/wire-schema";

export type ControlCommandFamily =
  | "health"
  | "session"
  | "intervention"
  | "claude-runtime"
  | "realtime"
  | "attachment"
  | "workspace"
  | "auth/provider-usage"
  | "reflection"
  | "agent-config"
  | "node-git"
  | "mcp-config";

export type ControlCommandPolicy =
  | "health"
  | "durable_mutation"
  | "bounded_result"
  | "fire_and_forget";

export type ControlCommandInventoryEntry = {
  type: ControlCommandType;
  family: ControlCommandFamily;
  policy: ControlCommandPolicy;
};

export const CONTROL_COMMAND_INVENTORY = [
  entry("health_check", "health", "health"),
  entry("create_session", "session", "durable_mutation"),
  entry("create_card_orchestration_decision", "session", "durable_mutation"),
  entry("prepare_card_orchestration_decision", "session", "bounded_result"),
  entry("interrupt_session", "session", "durable_mutation"),
  entry("delete_session", "session", "durable_mutation"),
  entry("acknowledge_session_review", "session", "durable_mutation"),
  entry("set_persistent_session_settings", "session", "durable_mutation"),
  entry("apply_persistent_session_instructions", "session", "durable_mutation"),
  entry("subscribe_events", "realtime", "fire_and_forget"),
  entry("list_sessions", "session", "bounded_result"),
  entry("list_runner_inventory", "session", "bounded_result"),
  entry("respond", "intervention", "durable_mutation"),
  entry("approve_tool", "intervention", "durable_mutation"),
  entry("reject_tool", "intervention", "durable_mutation"),
  entry("ensure_session_running", "intervention", "durable_mutation"),
  entry("intervene", "intervention", "durable_mutation"),
  entry("claude_runtime_list_tasks", "claude-runtime", "bounded_result"),
  entry("claude_runtime_task_output", "claude-runtime", "bounded_result"),
  entry("claude_runtime_stop_task", "claude-runtime", "durable_mutation"),
  entry("claude_runtime_background_tasks", "claude-runtime", "bounded_result"),
  entry("claude_runtime_list_schedules", "claude-runtime", "bounded_result"),
  entry("claude_runtime_delete_schedule", "claude-runtime", "durable_mutation"),
  entry("realtime_create_call", "realtime", "durable_mutation"),
  entry("realtime_event", "realtime", "durable_mutation"),
  entry("realtime_resolve_tool_approval", "realtime", "durable_mutation"),
  entry("import_attachment_from_url", "attachment", "durable_mutation"),
  entry("upload_attachment", "attachment", "durable_mutation"),
  entry("upload_attachment_start", "attachment", "durable_mutation"),
  entry("upload_attachment_chunk", "attachment", "durable_mutation"),
  entry("upload_attachment_finish", "attachment", "durable_mutation"),
  entry("upload_attachment_abort", "attachment", "durable_mutation"),
  entry("delete_session_attachments", "attachment", "durable_mutation"),
  entry("download_attachment", "attachment", "bounded_result"),
  entry("read_attachment_source", "attachment", "bounded_result"),
  entry("workspace_snapshot", "workspace", "bounded_result"),
  entry("workspace_file_read", "workspace", "bounded_result"),
  entry("workspace_file_diff", "workspace", "bounded_result"),
  entry("claude_auth_status", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_set_token", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_delete_token", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_get_usage", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_get_profile", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_accounts_list", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_account_update", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_account_delete", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_login_start", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_login_status", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_login_submit_code", "auth/provider-usage", "bounded_result"),
  entry("claude_auth_login_cancel", "auth/provider-usage", "bounded_result"),
  entry("agent_login_start", "auth/provider-usage", "bounded_result"),
  entry("agent_login_status", "auth/provider-usage", "bounded_result"),
  entry("agent_login_submit_code", "auth/provider-usage", "bounded_result"),
  entry("agent_login_cancel", "auth/provider-usage", "bounded_result"),
  entry("claude_central_pool_sync", "auth/provider-usage", "bounded_result"),
  entry("model_preset_secrets_sync", "auth/provider-usage", "bounded_result"),
  entry("mcp_central_sync", "mcp-config", "bounded_result"),
  entry("test_mcp_server", "mcp-config", "bounded_result"),
  entry("preview_agent_mcp", "mcp-config", "bounded_result"),
  entry("provider_usage_get", "auth/provider-usage", "bounded_result"),
  entry("reflect_brief", "reflection", "bounded_result"),
  entry("plan_agent_profile_update", "agent-config", "bounded_result"),
  entry("apply_agent_profile_update", "agent-config", "durable_mutation"),
  entry("list_agents_config_snapshots", "agent-config", "bounded_result"),
  entry("rollback_agents_config", "agent-config", "durable_mutation"),
  entry("node_git_status", "node-git", "bounded_result"),
  entry("node_git_identity_set", "node-git", "bounded_result"),
  entry("node_git_ssh_key_create", "node-git", "bounded_result"),
  entry("node_git_ssh_check", "node-git", "bounded_result"),
  entry("node_git_clone_start", "node-git", "bounded_result"),
  entry("node_git_clone_status", "node-git", "bounded_result"),
] as const satisfies readonly ControlCommandInventoryEntry[];

const INVENTORY_BY_TYPE = new Map<string, ControlCommandInventoryEntry>(
  CONTROL_COMMAND_INVENTORY.map((item) => [item.type, item]),
);

export function controlCommandPolicy(commandType: string): ControlCommandInventoryEntry {
  const inventory = INVENTORY_BY_TYPE.get(commandType);
  if (!inventory) {
    throw new Error(
      `Command type is not present in the control command inventory: ${commandType}`,
    );
  }
  return inventory;
}

export const LIST_RUNNER_INVENTORY_CONTROL_TIMEOUT_MS = 85_000;

export function boundedResultTimeoutMs(commandType: string, fallbackMs: number): number {
  switch (commandType) {
    case "mcp_central_sync": return 10_000;
    case "test_mcp_server": return 14_500;
    case "preview_agent_mcp": return 5_000;
    case "workspace_snapshot": return 5_000;
    case "node_git_status": return 10_000;
    case "node_git_identity_set": return 5_000;
    case "node_git_ssh_key_create": return 10_000;
    case "node_git_ssh_check": return 20_000;
    case "node_git_clone_start":
    case "node_git_clone_status": return 5_000;
    case "workspace_file_read":
    case "workspace_file_diff": return 30_000;
    case "provider_usage_get":
      // The provider has 45s; respond before orch's 46s command timeout.
      return 45_500;
    case "prepare_card_orchestration_decision":
    case "claude_auth_get_usage":
    case "claude_auth_get_profile":
      // Claude authentication retains its 14s usage budget; profile and
      // orchestration decision retain the existing control timeout.
      return 14_500;
    case "list_runner_inventory":
      // The first inventory after a soul-server restart waits for the runner
      // start scan and the live inventory before it can answer. The 900ms
      // control default rejected every retry (card #1273).
      // Orch gives this command 90s (orch-server-ts RUNNER_INVENTORY_COMMAND_TIMEOUT_MS)
      // and sends it over control whenever control is attached. The node must
      // answer inside that window, or its timeout error frame never reaches orch
      // in time: 5s under orch's limit leaves room for the frame to arrive. The
      // earlier 14.5s was the usage commands' "below orch's 15s" value, which
      // made every control retry fail once a scan ran past 14.5s (card #1266).
      return LIST_RUNNER_INVENTORY_CONTROL_TIMEOUT_MS;
    default:
      return fallbackMs;
  }
}

function entry(
  type: ControlCommandType,
  family: ControlCommandFamily,
  policy: ControlCommandPolicy,
): ControlCommandInventoryEntry {
  return { type, family, policy };
}
