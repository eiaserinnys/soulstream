import type { AgentProfile } from "@soulstream/agent-profile-contract";

import { type AntigravityGateCommandPolicy, parseClaudeToolItem } from "../antigravity/tool_policy.js";

export interface CodexShellDenyRule {
  item: string;
  command: string;
  prefix: boolean;
}

export interface CodexShellPolicy {
  denyAll: boolean;
  deny: CodexShellDenyRule[];
  /** null이면 허용 목록으로 좁히지 않는다. */
  allow: AntigravityGateCommandPolicy | null;
}

type ShellRuleSource = Pick<AgentProfile, "allowed_tools" | "disallowed_tools" | "claude_permission_mode">;

/** 프로필의 Bash 항목에서 Codex 셸 규칙을 만든다. 항목이 없어도 공통 판정이 걸리도록 늘 만든다. */
export function codexShellPolicy(agent: ShellRuleSource): CodexShellPolicy {
  let denyAll = false;
  const deny: CodexShellDenyRule[] = [];
  for (const item of agent.disallowed_tools ?? []) {
    const parsed = parseClaudeToolItem(item);
    if (parsed?.name !== "Bash") continue;
    if (parsed.parameter === undefined) {
      denyAll = true;
      continue;
    }
    const prefix = parsed.parameter.endsWith(":*");
    const command = prefix ? parsed.parameter.slice(0, -2) : parsed.parameter;
    deny.push({ item, command: command.replace(/\s+/g, " ").trim(), prefix });
  }
  return { denyAll, deny, allow: allowedCommands(agent) };
}

function allowedCommands(agent: ShellRuleSource): AntigravityGateCommandPolicy | null {
  if (agent.claude_permission_mode !== "dontAsk" || !Array.isArray(agent.allowed_tools)) return null;
  const allow: AntigravityGateCommandPolicy = { all: false, exact: [], prefixes: [] };
  for (const item of agent.allowed_tools) {
    const parsed = parseClaudeToolItem(item);
    if (parsed?.name !== "Bash") continue;
    if (parsed.parameter === undefined) return null;
    if (parsed.parameter.endsWith(":*")) allow.prefixes.push(parsed.parameter.slice(0, -2));
    else allow.exact.push(parsed.parameter);
  }
  return allow;
}
