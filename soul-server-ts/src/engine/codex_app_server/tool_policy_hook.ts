import { text } from "node:stream/consumers";
import { existsSync } from "node:fs";
import { asRecord } from "@soulstream/wire-schema/json-record";

import { shellQuote } from "../../agent_login/process_control.js";
import { checkAtomToolPolicy, TOOL_POLICY_MESSAGE_PREFIX } from "../../context/atom_tool_policy.js";
import { resolveRunnerModeLaunch } from "../../runner/runner_mode_launch.js";
import type { JsonObject } from "./protocol.js";

export const CODEX_TOOL_POLICY_HOOK_FLAG = "--codex-tool-policy-hook";
const events = ["PreToolUse", "UserPromptSubmit"] as const;
const timeout = 8;

export function codexToolPolicyHookCommand(atomNodeId: string): string {
  const { command, args } = resolveRunnerModeLaunch(import.meta.url, process.execPath, CODEX_TOOL_POLICY_HOOK_FLAG);
  const entry = args.at(-2)!;
  if (!existsSync(entry)) {
    throw new Error(`${TOOL_POLICY_MESSAGE_PREFIX}the Codex hook executable is unavailable.`);
  }
  const argv = [command, ...args, atomNodeId];
  const failure = `${TOOL_POLICY_MESSAGE_PREFIX}the Codex hook could not run.`;
  return process.platform === "win32"
    ? `& ${argv.map((arg) => `'${arg.replaceAll("'", "''")}'`).join(" ")}; if (!$?) { [Console]::Error.WriteLine('${failure}'); exit 2 }`
    : `${argv.map(shellQuote).join(" ")} || { printf '%s\\n' ${shellQuote(failure)} >&2; exit 2; }`;
}

export function codexHookDiscoveryArgs(command: string): string[] {
  const declaration = `[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=${timeout}}]}]`;
  return ["-c", "features.hooks=true", ...events.flatMap((event) => ["-c", `hooks.${event}=${declaration}`])];
}

export function trustedCodexToolPolicyHooks(command: string, response: unknown): JsonObject {
  const data = asRecord(response)?.data;
  const listed = Array.isArray(data) ? asRecord(data[0])?.hooks : undefined;
  const hooks = Array.isArray(listed) ? listed.map(asRecord) : [];
  const state: JsonObject = {};
  const config: JsonObject = { state };
  for (const event of events) {
    const eventName = event[0]!.toLowerCase() + event.slice(1);
    const hook = hooks.find((entry) => entry?.source === "sessionFlags"
      && entry.eventName === eventName && entry.handlerType === "command" && entry.command === command);
    if (typeof hook?.key !== "string" || typeof hook.currentHash !== "string") {
      throw new Error(`${TOOL_POLICY_MESSAGE_PREFIX}Codex did not load the ${event} hook.`);
    }
    state[hook.key] = { enabled: true, trusted_hash: hook.currentHash };
    config[event] = [{ hooks: [{ type: "command", command, timeout }] }];
  }
  return config;
}

export async function runCodexToolPolicyHook(atomNodeId: string): Promise<void> {
  let input: Record<string, unknown> | undefined;
  try {
    input = asRecord(JSON.parse(await text(process.stdin)));
  } catch {
    // Exit 2 refuses the operation when Codex cannot supply a readable hook input.
  }
  if (input?.hook_event_name === "UserPromptSubmit") {
    const reason = await checkAtomToolPolicy(atomNodeId, process.env);
    process.stdout.write(JSON.stringify(reason ? { decision: "block", reason } : {}));
  } else if (input?.hook_event_name === "PreToolUse" && typeof input.tool_name === "string") {
    const command = asRecord(input.tool_input)?.command;
    const reason = await checkAtomToolPolicy(atomNodeId, process.env, {
      toolName: input.tool_name,
      ...(input.tool_name === "Bash" && typeof command === "string" ? { command } : {}),
    });
    process.stdout.write(JSON.stringify(reason ? {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    } : {}));
  } else {
    process.stderr.write(`${TOOL_POLICY_MESSAGE_PREFIX}could not read the Codex hook input.\n`);
    process.exitCode = 2;
  }
}
