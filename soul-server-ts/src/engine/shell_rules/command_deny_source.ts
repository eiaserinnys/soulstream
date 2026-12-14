export interface ShellCommandDenyRule {
  item: string;
  command: string;
  prefix: boolean;
}

export function shellCommandDenyRule(item: string, parameter: string): ShellCommandDenyRule {
  const prefix = parameter.endsWith(":*");
  const command = prefix ? parameter.slice(0, -2) : parameter;
  return { item, command: command.replace(/\s+/g, " ").trim(), prefix };
}

/** Shared hook matcher. Requires withoutHeredocBodies from PROCESS_KILL_DENIAL_SOURCE. */
export const SHELL_COMMAND_DENY_SOURCE = String.raw`function stripPrefixes(segment) {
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
`;
