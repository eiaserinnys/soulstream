import { parseAccountScope, type AccountScope } from "@soulstream/wire-schema/account-scope";
import en from "../../../packages/i18n/src/locales/en/agents.json" with { type: "json" };
import ko from "../../../packages/i18n/src/locales/ko/agents.json" with { type: "json" };
import ja from "../../../packages/i18n/src/locales/ja/agents.json" with { type: "json" };
import zh from "../../../packages/i18n/src/locales/zh-Hans/agents.json" with { type: "json" };
import policy from "../policies/session-isolation.json" with { type: "json" };
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { Task } from "../task/task_models.js";
import { matchesSoulstreamMcpTool, summaryReadTools } from "@soulstream/mcp-contract";

export class TurnAccessUnavailableError extends Error {}

export function hostMessages(language?: string) {
  return (language === "ko" ? ko : language === "ja" ? ja : language === "zh-Hans" ? zh : en).profile.execution;
}

export type BackendScopes = Record<"claude" | "codex" | "antigravity", AccountScope>;

export function readAccountScopes(value: unknown): BackendScopes {
  if (value === undefined) return { claude: { kind: "all" }, codex: { kind: "all" }, antigravity: { kind: "all" } };
  try {
    if (!value || typeof value !== "object" || Object.keys(value).length !== 3) throw new TypeError();
    const scopes = value as Record<string, unknown>;
    return {
      claude: parseAccountScope(scopes.claude),
      codex: parseAccountScope(scopes.codex),
      antigravity: parseAccountScope(scopes.antigravity),
    };
  } catch {
    throw new Error(hostMessages().hostUnavailable);
  }
}

export interface HostDecision {
  deniedDeliveryIds?: string[];
  accountScopeByBackend?: BackendScopes;
  nonAdminOwner: boolean;
  summaryRun?: boolean;
  profileAllowListed: boolean;
  requiredTier?: "restricted";
  scopedSteering?: boolean;
}

export function explicitTools(decision: HostDecision, backend: string, agent: AgentProfile,
  task: Pick<Task, "allowedTools" | "disallowedTools" | "replyLanguage">): string[] | undefined {
  if (decision.summaryRun && (decision.profileAllowListed || decision.requiredTier !== "restricted")) {
    throw new Error(hostMessages(task.replyLanguage).hostUnavailable);
  }
  if (!decision.summaryRun && (!decision.nonAdminOwner || (decision.profileAllowListed && !decision.requiredTier))) return undefined;
  if (backend !== "claude") throw new Error(`${backend}: ${hostMessages(task.replyLanguage).hostRequired}`);
  return Object.entries(policy.tools).filter(([name, rule]) =>
    (decision.summaryRun ? rule.category === "allow" && summaryReadTools.has(name)
      : "unlisted" in rule && rule.unlisted === true)
    && [agent.allowed_tools, task.allowedTools].every(list => !list || list.some(t => matchesSoulstreamMcpTool(t, name)))
    && ![agent.disallowed_tools, task.disallowedTools].some(list => list?.some(t => matchesSoulstreamMcpTool(t, name)))
  ).map(([name]) => name);
}

/** Claude accepts both the bare server name and the server wildcard as MCP rules. */
export function normalizeMcpToolRule(rule: string): string {
  const name = rule.trim();
  return /^mcp__[A-Za-z0-9_-]+$/.test(name) && !name.slice("mcp__".length).includes("__")
    ? name + "__*"
    : name;
}
