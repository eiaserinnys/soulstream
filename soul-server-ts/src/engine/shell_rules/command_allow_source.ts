/**
 * 셸 허용 목록 판정. Gemini 게이트와 Codex 게이트가 자기 소스에 그대로 끼워 넣는다.
 */
export const SHELL_COMMAND_ALLOW_SOURCE = String.raw`function unsafeShell(command) {
  const characters = [";", "&", "|", "\u0060", ">", "<", "\n", "\r"];
  for (const character of characters) {
    if (command.indexOf(character) >= 0) return true;
  }
  return command.indexOf("$(") >= 0;
}

function allowedCommandList(policy) {
  const entries = policy.exact.concat(policy.prefixes);
  if (entries.length === 0) return "";
  const text = entries.join(" | ");
  return text.length > 600 ? text.slice(0, 600) + "..." : text;
}

function commandDenial(policy, command) {
  if (policy.all) return undefined;
  if (unsafeShell(command)) {
    const allowed = allowedCommandList(policy);
    return "shell metacharacters are not allowed; one command per call; " + (allowed ? "allowed: " + allowed : "no shell commands allowed");
  }
  if (policy.exact.indexOf(command) >= 0) return undefined;
  for (const prefix of policy.prefixes) {
    if (command === prefix || command.startsWith(prefix + " ")) return undefined;
  }
  const allowed = allowedCommandList(policy);
  return "command not allowed; " + (allowed ? "allowed: " + allowed : "no shell commands allowed");
}`;
