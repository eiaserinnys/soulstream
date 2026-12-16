import { SHELL_COMMAND_DENY_SOURCE } from "./command_deny_source.js";
import { SHELL_COMMAND_ALLOW_SOURCE } from "./command_allow_source.js";
import { BROAD_SEARCH_DENIAL_SOURCE } from "./broad_search_denial.js";
import { DETACHED_EXECUTION_DENIAL_SOURCE } from "./detached_execution_denial.js";
import { INLINE_PYTHON_DENIAL_SOURCE } from "./inline_python_denial.js";
import { PROCESS_KILL_DENIAL_SOURCE } from "./process_kill_denial.js";

/**
 * Codex PreToolUse 훅이 부르는 자기완결 게이트 소스(node 내장 모듈만 사용).
 * 인자는 정책 파일 하나다. 막을 때는 deny JSON, 통과는 빈 출력이고 종료 코드는 둘 다 0이다.
 */
export const CODEX_SHELL_GATE_SOURCE = String.raw`"use strict";
const fs = require("node:fs");

function pass() {
  process.exit(0);
}
function block(permissionDecisionReason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason,
  } }));
  process.exit(0);
}
function deny(reason) {
  block("Blocked by the Soulstream agent profile shell rules: " + reason);
}

${SHELL_COMMAND_ALLOW_SOURCE}

${PROCESS_KILL_DENIAL_SOURCE}

${BROAD_SEARCH_DENIAL_SOURCE}

${INLINE_PYTHON_DENIAL_SOURCE}

${DETACHED_EXECUTION_DENIAL_SOURCE}

${SHELL_COMMAND_DENY_SOURCE}

try {
  const policy = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (typeof input.tool_name !== "string") deny("invalid hook input");
  if (input.tool_name !== "Bash") pass();
  const command = input.tool_input.command;
  if (typeof command !== "string") deny("invalid hook input");
  const processKill = processKillDenial(command);
  if (processKill) block(processKill);
  const broadSearch = broadSearchDenial(command);
  if (broadSearch) block(broadSearch);
  const inlinePython = inlinePythonDenial(command);
  if (inlinePython) block(inlinePython);
  const detached = detachedExecutionDenial(command);
  if (detached) block(detached);
  if (policy.denyAll) deny("disallowed_tools has Bash");
  const rule = deniedRule(policy.deny, command);
  if (rule) deny("disallowed_tools has " + rule.item);
  if (policy.allow) {
    const reason = command.trim() === "" ? "missing command" : commandDenial(policy.allow, command.trim());
    if (reason) deny("allowed_tools (dontAsk): " + reason);
  }
  pass();
} catch (error) {
  deny("shell rule check failed: " + (error && error.message ? error.message : String(error)));
}
`;
