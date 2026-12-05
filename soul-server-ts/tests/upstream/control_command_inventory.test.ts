import { describe, expect, it } from "vitest";
import { CONTROL_COMMAND_TYPES } from "@soulstream/wire-schema";

import { createMcpConfigCommandFamily } from "../../src/upstream/mcp_config_command_family.js";
import { createWorkspaceCommandFamily } from "../../src/upstream/workspace_command_family.js";
import { createAgentConfigCommandFamily } from "../../src/upstream/agent_config_command_family.js";
import { createAttachmentCommandFamily } from "../../src/upstream/attachment_command_family.js";
import { createAuthCommandFamily } from "../../src/upstream/auth_command_family.js";
import { createClaudeRuntimeCommandFamily } from "../../src/upstream/claude_runtime_command_family.js";
import {
  CONTROL_COMMAND_INVENTORY,
  boundedResultTimeoutMs,
  controlCommandPolicy,
} from "../../src/upstream/control_command_inventory.js";
import { createHealthCommandFamily } from "../../src/upstream/health_command_family.js";
import { createModelPresetSecretCommandFamily } from "../../src/upstream/model_preset_secret_command_family.js";
import { createInterventionCommandFamily } from "../../src/upstream/intervention_command_family.js";
import { createRealtimeCommandFamily } from "../../src/upstream/realtime_command_family.js";
import { createReflectionCommandFamily } from "../../src/upstream/reflection_command_family.js";
import { createNodeGitCommandFamily } from "../../src/upstream/node_git_command_family.js";
import { createSessionCommandFamily } from "../../src/upstream/session_command_family.js";

describe("control command inventory", () => {
  it("covers every dispatcher command type exactly once", () => {
    const handlerTypes = Object.keys({
      ...createHealthCommandFamily({} as never),
      ...createSessionCommandFamily({} as never),
      ...createInterventionCommandFamily({} as never),
      ...createClaudeRuntimeCommandFamily({} as never),
      ...createRealtimeCommandFamily({} as never),
      ...createAttachmentCommandFamily({} as never),
      ...createWorkspaceCommandFamily({} as never),
      ...createAuthCommandFamily({} as never),
      ...createMcpConfigCommandFamily({} as never),
      ...createReflectionCommandFamily({} as never),
      ...createAgentConfigCommandFamily({} as never),
      ...createNodeGitCommandFamily({} as never),
      ...createModelPresetSecretCommandFamily({} as never),
    }).sort();
    const inventoryTypes = CONTROL_COMMAND_INVENTORY.map(({ type }) => type).sort();

    expect(inventoryTypes).toHaveLength(71);
    expect(new Set(inventoryTypes).size).toBe(inventoryTypes.length);
    expect(inventoryTypes).toEqual(handlerTypes);
    expect(inventoryTypes).toEqual([...CONTROL_COMMAND_TYPES].sort());
  });

  it("has the nine approved families and only one fire-and-forget command", () => {
    expect(new Set(CONTROL_COMMAND_INVENTORY.map(({ family }) => family))).toEqual(
      new Set([
        "health",
        "session",
        "intervention",
        "claude-runtime",
        "realtime",
        "attachment",
        "workspace",
        "auth/provider-usage",
        "reflection",
        "agent-config",
        "node-git",
        "mcp-config",
      ]),
    );
    expect(
      CONTROL_COMMAND_INVENTORY.filter(({ policy }) => policy === "fire_and_forget"),
    ).toEqual([
      expect.objectContaining({ type: "subscribe_events", family: "realtime" }),
    ]);
  });

  it("locks the full nine-family policy decision table", () => {
    expect(CONTROL_COMMAND_INVENTORY).toEqual([
      { type: "health_check", family: "health", policy: "health" },
      { type: "create_session", family: "session", policy: "durable_mutation" },
      { type: "create_card_orchestration_decision", family: "session", policy: "durable_mutation" },
      { type: "prepare_card_orchestration_decision", family: "session", policy: "bounded_result" },
      { type: "interrupt_session", family: "session", policy: "durable_mutation" },
      { type: "delete_session", family: "session", policy: "durable_mutation" },
      { type: "acknowledge_session_review", family: "session", policy: "durable_mutation" },
      { type: "set_persistent_session_settings", family: "session", policy: "durable_mutation" },
      { type: "apply_persistent_session_instructions", family: "session", policy: "durable_mutation" },
      { type: "subscribe_events", family: "realtime", policy: "fire_and_forget" },
      { type: "list_sessions", family: "session", policy: "bounded_result" },
      { type: "list_runner_inventory", family: "session", policy: "bounded_result" },
      { type: "respond", family: "intervention", policy: "durable_mutation" },
      { type: "approve_tool", family: "intervention", policy: "durable_mutation" },
      { type: "reject_tool", family: "intervention", policy: "durable_mutation" },
      { type: "ensure_session_running", family: "intervention", policy: "durable_mutation" },
      { type: "intervene", family: "intervention", policy: "durable_mutation" },
      { type: "claude_runtime_list_tasks", family: "claude-runtime", policy: "bounded_result" },
      { type: "claude_runtime_task_output", family: "claude-runtime", policy: "bounded_result" },
      { type: "claude_runtime_stop_task", family: "claude-runtime", policy: "durable_mutation" },
      { type: "claude_runtime_background_tasks", family: "claude-runtime", policy: "bounded_result" },
      { type: "claude_runtime_list_schedules", family: "claude-runtime", policy: "bounded_result" },
      { type: "claude_runtime_delete_schedule", family: "claude-runtime", policy: "durable_mutation" },
      { type: "realtime_create_call", family: "realtime", policy: "durable_mutation" },
      { type: "realtime_event", family: "realtime", policy: "durable_mutation" },
      { type: "realtime_resolve_tool_approval", family: "realtime", policy: "durable_mutation" },
      { type: "import_attachment_from_url", family: "attachment", policy: "durable_mutation" },
      { type: "upload_attachment", family: "attachment", policy: "durable_mutation" },
      { type: "upload_attachment_start", family: "attachment", policy: "durable_mutation" },
      { type: "upload_attachment_chunk", family: "attachment", policy: "durable_mutation" },
      { type: "upload_attachment_finish", family: "attachment", policy: "durable_mutation" },
      { type: "upload_attachment_abort", family: "attachment", policy: "durable_mutation" },
      { type: "delete_session_attachments", family: "attachment", policy: "durable_mutation" },
      { type: "download_attachment", family: "attachment", policy: "bounded_result" },
      { type: "read_attachment_source", family: "attachment", policy: "bounded_result" },
      { type: "workspace_snapshot", family: "workspace", policy: "bounded_result" },
      { type: "workspace_file_read", family: "workspace", policy: "bounded_result" },
      { type: "workspace_file_diff", family: "workspace", policy: "bounded_result" },
      { type: "claude_auth_status", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_set_token", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_delete_token", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_get_usage", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_get_profile", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_accounts_list", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_account_update", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_account_delete", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_login_start", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_login_status", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_login_submit_code", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_auth_login_cancel", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "agent_login_start", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "agent_login_status", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "agent_login_submit_code", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "agent_login_cancel", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "claude_central_pool_sync", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "model_preset_secrets_sync", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "mcp_central_sync", family: "mcp-config", policy: "bounded_result" },
      { type: "test_mcp_server", family: "mcp-config", policy: "bounded_result" },
      { type: "preview_agent_mcp", family: "mcp-config", policy: "bounded_result" },
      { type: "provider_usage_get", family: "auth/provider-usage", policy: "bounded_result" },
      { type: "reflect_brief", family: "reflection", policy: "bounded_result" },
      { type: "plan_agent_profile_update", family: "agent-config", policy: "bounded_result" },
      { type: "apply_agent_profile_update", family: "agent-config", policy: "durable_mutation" },
      { type: "list_agents_config_snapshots", family: "agent-config", policy: "bounded_result" },
      { type: "rollback_agents_config", family: "agent-config", policy: "durable_mutation" },
      { type: "node_git_status", family: "node-git", policy: "bounded_result" },
      { type: "node_git_identity_set", family: "node-git", policy: "bounded_result" },
      { type: "node_git_ssh_key_create", family: "node-git", policy: "bounded_result" },
      { type: "node_git_ssh_check", family: "node-git", policy: "bounded_result" },
      { type: "node_git_clone_start", family: "node-git", policy: "bounded_result" },
      { type: "node_git_clone_status", family: "node-git", policy: "bounded_result" },
    ]);
  });

  it("rejects command types that are absent from the decision table", () => {
    expect(() => controlCommandPolicy("unreviewed_command")).toThrow(
      /not present in the control command inventory/,
    );
  });

  it("uses distinct budgets for provider usage and Claude authentication", () => {
    for (const commandType of [
      "claude_auth_get_usage",
      "claude_auth_get_profile",
    ]) {
      expect(boundedResultTimeoutMs(commandType, 900)).toBe(14_500);
    }
    expect(boundedResultTimeoutMs("provider_usage_get", 900)).toBe(45_500);
    expect(boundedResultTimeoutMs("prepare_card_orchestration_decision", 900)).toBe(14_500);
    expect(boundedResultTimeoutMs("test_mcp_server", 900)).toBe(14_500);
    expect(boundedResultTimeoutMs("preview_agent_mcp", 900)).toBe(5_000);
    expect(boundedResultTimeoutMs("list_sessions", 900)).toBe(900);
  });

  it("gives each node_git command its own budget", () => {
    expect(boundedResultTimeoutMs("node_git_status", 900)).toBe(10_000);
    expect(boundedResultTimeoutMs("node_git_identity_set", 900)).toBe(5_000);
    expect(boundedResultTimeoutMs("node_git_ssh_key_create", 900)).toBe(10_000);
    expect(boundedResultTimeoutMs("node_git_ssh_check", 900)).toBe(20_000);
    expect(boundedResultTimeoutMs("node_git_clone_start", 900)).toBe(5_000);
    expect(boundedResultTimeoutMs("node_git_clone_status", 900)).toBe(5_000);
  });

  it("gives list_runner_inventory 85 seconds (card #1266 U6) and leaves other commands on 900 milliseconds", () => {
    expect(boundedResultTimeoutMs("list_runner_inventory", 900)).toBe(85_000);
    expect(boundedResultTimeoutMs("claude_runtime_background_tasks", 900)).toBe(900);
  });
});
