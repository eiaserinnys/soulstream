type ShellToken = { kind: "word" | "redirect" | "separator"; value: string };

const shellTokens = /[^\S\n]+|(?<redirect>\d*(?:<<<|<<-|<<|<>&|<>|<&|&>>|&>|>>|>\||>&|>|<))|(?<separator>[;&|()\n]+)|(?<word>(?:"(?:\\.|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s;&|()<>"'\\])+)/gy;

function isAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

function unquote(word: string): string {
  return word.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|\\([\s\S])/g,
    (_part, single: string | undefined, double: string | undefined, escaped: string | undefined) =>
      single ?? double?.replace(/\\(["\\$\x60\n])/g, (_escape, char: string) => char === "\n" ? "" : char)
      ?? (escaped === "\n" ? "" : escaped!));
}

function tokenize(source: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  for (let offset = 0; offset < source.length;) {
    if (source[offset] === "#") {
      const newline = source.indexOf("\n", offset);
      offset = newline === -1 ? source.length : newline;
      continue;
    }
    shellTokens.lastIndex = offset;
    const match = shellTokens.exec(source);
    if (!match?.groups) break;
    offset = shellTokens.lastIndex;
    const { word, redirect, separator } = match.groups;
    if (word !== undefined) tokens.push({ kind: "word", value: unquote(word) });
    if (redirect !== undefined) tokens.push({ kind: "redirect", value: redirect });
    if (separator !== undefined) tokens.push({ kind: "separator", value: separator });
  }
  return tokens;
}

const optionOperands = new Map([
  ["env", new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0"])],
  ["timeout", new Set(["-s", "--signal", "-k", "--kill-after"])],
  ["xargs", new Set(["-a", "--arg-file", "-d", "--delimiter", "-E", "-I", "-L", "-n",
    "--max-args", "-P", "--max-procs", "-s", "--max-chars", "--process-slot-var"])],
  ["git", new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"])],
]);

function skipOptions(words: string[], start: number, command: string): number {
  let index = start;
  for (; index < words.length; index++) {
    const option = words[index]!;
    if (option === "--") return index + 1;
    if (!option.startsWith("-") || option === "-") break;
    if (optionOperands.get(command)?.has(option)) index++;
  }
  return index;
}

function executableName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

const shellNames = new Set(["sh", "bash", "dash", "zsh", "ksh"]);
const shellPrefixes = new Set(["{", "if", "then", "elif", "else", "while", "until", "do", "!"]);

function* unwrap(words: string[]): Generator<string[]> {
  let start = 0;
  while (start < words.length) {
    while (isAssignment(words[start] ?? "") || shellPrefixes.has(words[start] ?? "")) start++;
    const name = executableName(words[start] ?? "");
    if (!name) return;
    yield words.slice(start);
    switch (name) {
      case "env":
      case "xargs":
        start = skipOptions(words, start + 1, name);
        break;
      case "timeout":
        start = skipOptions(words, start + 1, name) + 1;
        break;
      case "command":
      case "exec":
        if (name === "command" && /^-[pvV]*[vV]/.test(words[start + 1] ?? "")) return;
        start = skipOptions(words, start + 1, name);
        break;
      default:
        if (shellNames.has(name)) {
          let index = start + 1;
          for (; words[index]?.startsWith("-") && words[index] !== "--"; index++) {
            if (!/^-[^-]*c/.test(words[index]!)) continue;
            if (words[index + 1] !== undefined) yield* simpleCommands(words[index + 1]!);
            break;
          }
        }
        return;
    }
  }
}

export function* simpleCommands(source: string): Generator<string[]> {
  // shortcut: inspect literal shell commands, use a full shell parser if expansion or heredoc coverage becomes required.
  let words: string[] = [];
  let redirectTarget = false;
  for (const token of tokenize(source)) {
    if (token.kind === "separator") {
      yield* unwrap(words);
      words = [];
      redirectTarget = false;
    } else if (token.kind === "redirect") {
      redirectTarget = true;
    } else if (redirectTarget) {
      redirectTarget = false;
    } else {
      words.push(token.value);
    }
  }
  yield* unwrap(words);
}

export function commandMatches(words: string[], pattern: string[]): boolean {
  const name = executableName(words[0] ?? "");
  if (name !== executableName(pattern[0] ?? "")) return false;
  if (pattern.length === 1) return true;
  const start = name === "git" ? skipOptions(words, 1, name) : 1;
  const options = new Set<string>();
  const subcommand: string[] = [];
  let parsingOptions = true;
  for (const word of words.slice(start)) {
    if (parsingOptions && word === "--") {
      parsingOptions = false;
    } else if (parsingOptions && /^-[A-Za-z]+$/.test(word)) {
      for (const letter of word.slice(1)) options.add(letter);
    } else {
      subcommand.push(word);
    }
  }
  let index = 0;
  return pattern.slice(1).every((word) => /^-[A-Za-z]+$/.test(word)
    ? [...word.slice(1)].every((letter) => options.has(letter))
    : subcommand[index++] === word);
}
