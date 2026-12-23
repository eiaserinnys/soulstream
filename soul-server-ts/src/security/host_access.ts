import en from "../../../packages/i18n/src/locales/en/agents.json" with { type: "json" };
import ko from "../../../packages/i18n/src/locales/ko/agents.json" with { type: "json" };
import ja from "../../../packages/i18n/src/locales/ja/agents.json" with { type: "json" };
import zh from "../../../packages/i18n/src/locales/zh-Hans/agents.json" with { type: "json" };
import policy from "../policies/session-isolation.json" with { type: "json" };
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { Task } from "../task/task_models.js";
import { isSoulstreamMcpServerName } from "../engine/soulstream_internal_mcp.js";

export function hostMessages(language?: string) {
  return (language === "ko" ? ko : language === "ja" ? ja : language === "zh-Hans" ? zh : en).profile.execution;
}

export interface HostDecision {
  nonAdminOwner: boolean;
  profileAllowListed: boolean;
  requiredTier?: "restricted";
  scopedSteering?: boolean;
}

export function explicitTools(decision: HostDecision, backend: string, agent: AgentProfile,
  task: Pick<Task, "allowedTools" | "disallowedTools" | "replyLanguage">): string[] | undefined {
  if (!decision.nonAdminOwner || (decision.profileAllowListed && !decision.requiredTier)) return undefined;
  if (backend !== "claude") throw new Error(`${backend}: ${hostMessages(task.replyLanguage).hostRequired}`);
  const matches = (entry: string, name: string) => {
    const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(entry.trim()) ?? [];
    return !!server && isSoulstreamMcpServerName(server) && (tool === name || tool === "*");
  };
  return Object.entries(policy.tools).filter(([name, rule]) =>
    "unlisted" in rule && rule.unlisted === true
    && [agent.allowed_tools, task.allowedTools].every(list => !list || list.some(t => matches(t, name)))
    && ![agent.disallowed_tools, task.disallowedTools].some(list => list?.some(t => matches(t, name)))
  ).map(([name]) => name);
}

export function withoutAtomKey<T extends Record<string, string | undefined>>(env: T): T {
  const copy = { ...env };
  for (const key of Object.keys(copy)) if (key.toUpperCase() === "ATOM_API_KEY") delete copy[key];
  return copy;
}
