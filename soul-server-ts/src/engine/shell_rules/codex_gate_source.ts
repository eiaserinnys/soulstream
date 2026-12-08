import { SHELL_COMMAND_ALLOW_SOURCE } from "./command_allow_source.js";

/**
 * Codex PreToolUse 훅이 부르는 자기완결 게이트 소스(node 내장 모듈만 사용).
 * 인자는 정책 파일 하나다. 막을 때는 deny JSON, 통과는 빈 출력이고 종료 코드는 둘 다 0이다.
 */
export const CODEX_SHELL_GATE_SOURCE = String.raw`"use strict";
const fs = require("node:fs");

function pass() {
  process.exit(0);
}
function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "Blocked by the Soulstream agent profile shell rules: " + reason,
  } }));
  process.exit(0);
}

${SHELL_COMMAND_ALLOW_SOURCE}

function withoutHeredocBodies(text) {
  const lines = text.split("\n");
  const kept = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    kept.push(line);
    for (const match of line.matchAll(/(?<!<)<<(-?)[ \t]*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_.-]*))/g)) {
      const word = match[2] || match[3] || match[4];
      let end = index + 1;
      while (end < lines.length && (match[1] ? lines[end].replace(/^\t+/, "") : lines[end]) !== word) end += 1;
      const delimiterFound = end < lines.length;
      if (delimiterFound) index = end;
    }
  }
  return kept.join("\n");
}

function stripPrefixes(segment) {
  let rest = segment.trimStart();
  for (;;) {
    const match = rest.match(/^(?:sudo|env)(?:\s+-\S*)*(?=\s|$)/)
      ?? rest.match(/^[A-Za-z_][A-Za-z0-9_]*\+?=(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])*(?=\s|$)/)
      ?? rest.match(/^(?:command|exec|nohup|time|!)(?=\s|$)/);
    if (!match) return rest;
    rest = rest.slice(match[0].length).trimStart();
  }
}

function deniedRule(rules, text) {
  for (const segment of withoutHeredocBodies(text).split(/\n|\r|&&|\|\||\$\(|[;|&\u0060()]/)) {
    const rest = stripPrefixes(segment);
    const nested = rest.match(/^(?:bash|sh|zsh)\s+-[a-z]*c\s+(['"])([\s\S]*)$/);
    if (nested) {
      const end = nested[2].lastIndexOf(nested[1]);
      const rule = deniedRule(rules, end < 0 ? nested[2] : nested[2].slice(0, end));
      if (rule) return rule;
    }
    const command = rest.replace(/\s+/g, " ").trim();
    const normalizedGit = rest.replace(
      /^git(?:\s+(?:-[Cc]\s+|--(?:git-dir|work-tree)=)(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])+|\s+(?:--no-pager|-P)(?=\s|$))+(?=\s|$)/,
      "git",
    ).replace(/\s+/g, " ").trim();
    if (!command) continue;
    const candidates = [command, normalizedGit].flatMap(value => [value, value.replace(/["']+$/, "").trimEnd()]);
    for (const rule of rules) {
      if (candidates.some(value => value === rule.command || (rule.prefix && value.startsWith(rule.command + " ")))) {
        return rule;
      }
    }
  }
  return undefined;
}

try {
  const policy = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (typeof input.tool_name !== "string") deny("invalid hook input");
  if (input.tool_name !== "Bash") pass();
  const command = input.tool_input.command;
  if (typeof command !== "string") deny("invalid hook input");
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
