import { z } from "zod";

import { fetchAtomMarkdownResult } from "./atom_context.js";
import { commandMatches, simpleCommands } from "./shell_tool_policy.js";

const Entry = z.string().trim().min(1).refine((entry) => !entry.startsWith("tool:")
  || /^tool:[A-Za-z0-9_.-]+$/.test(entry));
const Policy = z.strictObject({ disallowed: z.array(Entry), allowed: z.array(Entry) });
type Policy = z.infer<typeof Policy>;

type Invocation = { toolName: string; command?: string };
export const TOOL_POLICY_MESSAGE_PREFIX = "Soulstream tool policy: ";

export async function readAtomToolPolicy(nodeId: string, env: NodeJS.ProcessEnv): Promise<Policy> {
  const result = await fetchAtomMarkdownResult({
    enabled: env.ATOM_ENABLED !== "false",
    serverUrl: env.ATOM_SERVER_URL ?? "",
    apiKey: env.ATOM_API_KEY ?? "",
  }, { nodeId, depth: 0, titlesOnly: false, includeIds: false }, { warn() {} }, 3_000);
  const blocks = [...(result.markdown ?? "").matchAll(/^\s*```json[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm)];
  if (result.status !== "ok" || blocks.length !== 1) throw new Error("Missing Atom tool policy");
  return Policy.parse(JSON.parse(blocks[0]![1]!));
}

export async function checkAtomToolPolicy(
  nodeId: string,
  env: NodeJS.ProcessEnv,
  invocation?: Invocation,
): Promise<string | undefined> {
  try {
    const policy = await readAtomToolPolicy(nodeId, env);
    if (invocation === undefined) return undefined;
    const denial = findPolicyDenial(policy, invocation);
    return denial === undefined ? undefined : `${TOOL_POLICY_MESSAGE_PREFIX}blocked by "${denial}".`;
  } catch {
    return `${TOOL_POLICY_MESSAGE_PREFIX}could not read the Atom list ${nodeId}. Try again when the list is available and valid.`;
  }
}

export function findPolicyDenial(policy: Policy, { toolName, command }: Invocation): string | undefined {
  const isTool = (entry: string) => entry === `tool:${toolName}`;
  if (!policy.allowed.some(isTool)) {
    const deniedTool = policy.disallowed.find(isTool);
    if (deniedTool !== undefined) return deniedTool;
  }
  if (command === undefined) return undefined;
  for (const words of simpleCommands(command)) {
    const matches = (entry: string) => !entry.startsWith("tool:") && commandMatches(words, entry.split(/\s+/));
    if (policy.allowed.some(matches)) continue;
    const deniedCommand = policy.disallowed.find(matches);
    if (deniedCommand !== undefined) return deniedCommand;
  }
  return undefined;
}
