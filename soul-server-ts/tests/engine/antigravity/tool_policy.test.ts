import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_TOOL_GATE_SOURCE,
  antigravitySubagentTools,
  computeAntigravityToolPolicy,
} from "../../../src/engine/antigravity/tool_policy.js";
import { makeTempDirSync } from "../../helpers/temp_dir.js";
import {
  AGENT_U_ALLOWED,
  AGENT_U_DENIED,
  AGENT_U_SEAL_SCRIPTS,
} from "./agent_u_policy_fixture.js";

describe("Antigravity restricted tool policy", () => {
  it("computes agent-u's definition tools from the allow and deny lists", () => {
    const policy = computeAntigravityToolPolicy({
      allowedTools: AGENT_U_ALLOWED,
      disallowedTools: AGENT_U_DENIED,
      agentId: "agent-u",
    });

    expect(policy.definitionTools).toEqual([
      "view_file",
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
      "run_command",
      "invoke_subagent",
      "wait",
      "send_message",
      "finish",
    ]);
    expect(policy.definitionTools).not.toContain("grep_search");
    expect(policy.definitionTools).not.toContain("find_by_name");
    expect(policy.definitionTools).not.toContain("list_dir");
    expect(policy.definitionTools).not.toContain("define_subagent");
  });

  it("carries path, command, and MCP rules into the gate policy", () => {
    const policy = computeAntigravityToolPolicy({
      allowedTools: AGENT_U_ALLOWED,
      disallowedTools: AGENT_U_DENIED,
      agentId: "agent-u",
    });

    expect(policy.gate.write).toEqual({
      all: false,
      paths: [{ path: "/home/user/workspace/.local/tmp", subtree: true }],
    });
    expect(policy.gate.edit).toEqual({
      all: false,
      paths: [{ path: "/home/user/workspace/.local/tmp", subtree: true }],
    });
    expect(policy.gate.command).toEqual({
      all: false,
      exact: [],
      prefixes: [
        `python3 ${AGENT_U_SEAL_SCRIPTS}/seal.py spec`,
        `python3 ${AGENT_U_SEAL_SCRIPTS}/haniel_approve.py`,
      ],
    });
    expect(policy.gate.mcp.gatewayServer).toBe("profile-agent-u");
    expect(policy.gate.mcp.toolSeparator).toBe("__");
    expect(policy.gate.mcp.allow).toEqual([
      "mcp__soulstream__get_card",
      "mcp__soulstream__update_card_now",
      "mcp__soulstream__create_agent_session",
      "mcp__atom__compile_subtree",
    ]);
    expect(policy.gate.mcp.deny).toEqual([
      "mcp__soulstream__delete_session",
      "mcp__atom__update_card",
    ]);
  });

  it("lets a denied built-in win over the allow list", () => {
    const policy = computeAntigravityToolPolicy({
      allowedTools: ["Read", "Glob", "Grep", "Bash"],
      disallowedTools: ["Read", "Grep"],
      agentId: "denied",
    });

    expect(policy.definitionTools).toEqual(["run_command", "find_by_name", "list_dir", "finish"]);
  });

  it("denies Agent entirely only for a bare Agent restriction", () => {
    const policy = computeAntigravityToolPolicy({ allowedTools: ["Agent"], disallowedTools: ["Agent"], agentId: "test" });
    expect(policy.definitionTools).not.toContain("invoke_subagent");
    expect(policy.definitionTools).not.toContain("wait");
  });

  it("denies killing processes by name even with Bash allowed and for a subagent", () => {
    const directory = makeTempDirSync("agy-gate-kill-");
    const gatePath = join(directory, "tool-gate.cjs");
    const policyPath = join(directory, "policy.json");
    const parentConversationFile = join(directory, "parent-conversation");
    const { gate } = computeAntigravityToolPolicy({ allowedTools: ["Bash"], agentId: "kill" });
    writeFileSync(gatePath, ANTIGRAVITY_TOOL_GATE_SOURCE);
    writeFileSync(parentConversationFile, "parent");
    writeFileSync(policyPath, JSON.stringify({
      ...gate, allowedTools: ["run_command"], subagentTools: ["run_command"], parentConversationFile,
    }));
    const decide = (conversationId: string, CommandLine: string) => JSON.parse(spawnSync(
      process.execPath,
      [gatePath, policyPath],
      { input: JSON.stringify({ conversationId, toolCall: { name: "run_command", args: { CommandLine } } }), encoding: "utf8" },
    ).stdout) as { decision: string; reason?: string };

    for (const conversationId of ["parent", "child"]) {
      expect(decide(conversationId, "pkill node")).toEqual({
        decision: "deny",
        reason: expect.stringContaining("kill <PID>"),
      });
      expect(decide(conversationId, "kill 12345")).toEqual({ decision: "allow" });
    }
  });

  it("denies broad search, inline python, and detached execution in the gate for a subagent too", () => {
    const directory = makeTempDirSync("agy-gate-shell-rules-");
    const gatePath = join(directory, "tool-gate.cjs");
    const policyPath = join(directory, "policy.json");
    const parentConversationFile = join(directory, "parent-conversation");
    const { gate } = computeAntigravityToolPolicy({ allowedTools: ["Bash"], agentId: "shell-rules" });
    writeFileSync(gatePath, ANTIGRAVITY_TOOL_GATE_SOURCE);
    writeFileSync(parentConversationFile, "parent");
    writeFileSync(policyPath, JSON.stringify({
      ...gate, allowedTools: ["run_command"], subagentTools: ["run_command"], parentConversationFile,
    }));
    const decide = (conversationId: string, CommandLine: string) => JSON.parse(spawnSync(
      process.execPath,
      [gatePath, policyPath],
      { input: JSON.stringify({ conversationId, toolCall: { name: "run_command", args: { CommandLine } } }), encoding: "utf8" },
    ).stdout) as { decision: string; reason?: string };

    for (const conversationId of ["parent", "child"]) {
      expect(decide(conversationId, "find / -name x")).toEqual({
        decision: "deny",
        reason: expect.stringContaining("-maxdepth"),
      });
      expect(decide(conversationId, `python3 -c "print(1)\nprint(2)"`)).toEqual({
        decision: "deny",
        reason: expect.stringContaining("heredoc"),
      });
      expect(decide(conversationId, "nohup x &")).toEqual({
        decision: "deny",
        reason: expect.stringContaining("PID"),
      });
    }
  });

  it("denies the four shell rules without an allowed list", () => {
    const directory = makeTempDirSync("agy-gate-deny-only-");
    const gatePath = join(directory, "tool-gate.cjs");
    const policyPath = join(directory, "policy.json");
    const { gate } = computeAntigravityToolPolicy({ agentId: "deny-only" });
    writeFileSync(gatePath, ANTIGRAVITY_TOOL_GATE_SOURCE);
    writeFileSync(policyPath, JSON.stringify(gate));
    const decide = (CommandLine: string) => JSON.parse(spawnSync(
      process.execPath,
      [gatePath, policyPath],
      { input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine } } }), encoding: "utf8" },
    ).stdout) as { decision: string; reason?: string };

    expect(decide("pkill node")).toEqual({ decision: "deny", reason: expect.stringContaining("kill <PID>") });
    expect(decide("find / -name x")).toEqual({ decision: "deny", reason: expect.stringContaining("-maxdepth") });
    expect(decide(`python3 -c "print(1)\nprint(2)"`)).toEqual({ decision: "deny", reason: expect.stringContaining("heredoc") });
    expect(decide("nohup x &")).toEqual({ decision: "deny", reason: expect.stringContaining("PID") });
    expect(decide("ls")).toEqual({ decision: "allow" });
  });

  it("maps the internal server alias back to its original name in the gate", () => {
    const directory = makeTempDirSync("agy-gate-internal-");
    const gatePath = join(directory, "tool-gate.cjs");
    const policyPath = join(directory, "policy.json");
    const parentConversationFile = join(directory, "parent-conversation");
    const { gate } = computeAntigravityToolPolicy({
      allowedTools: ["mcp__soulstream__set_card_status"],
      disallowedTools: ["mcp__soulstream__delete_session"],
      agentId: "fixture-profile-a",
      internalServerName: "soulstream",
    });
    writeFileSync(gatePath, ANTIGRAVITY_TOOL_GATE_SOURCE);
    writeFileSync(parentConversationFile, "parent");
    writeFileSync(policyPath, JSON.stringify({ ...gate, allowedTools: [], parentConversationFile }));
    const alias = Object.keys(gate.mcp.internalServers)[0]!;
    const decide = (ToolName: string) => JSON.parse(spawnSync(
      process.execPath,
      [gatePath, policyPath],
      { input: JSON.stringify({ toolCall: { name: "call_mcp_tool", args: { ServerName: alias, ToolName, Arguments: {} } } }), encoding: "utf8" },
    ).stdout) as { decision: string; reason?: string };

    expect(decide("set_card_status")).toEqual({ decision: "allow" });
    expect(decide("delete_session")).toEqual({ decision: "deny", reason: "mcp tool denied" });
  });

  it("maps a Claude eye definition's tools for a subagent", () => {
    expect(antigravitySubagentTools(["Read", "Grep", "Glob", "Bash"])).toEqual([
      "view_file",
      "run_command",
      "find_by_name",
      "list_dir",
      "grep_search",
      "send_message",
      "finish",
    ]);
  });
});
