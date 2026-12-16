import { PROCESS_KILL_DENIAL_SOURCE } from "./process_kill_denial.js";

/** Requires withoutHeredocBodies, programName from PROCESS_KILL_DENIAL_SOURCE. */
export const INLINE_PYTHON_DENIAL_SOURCE = String.raw`function inlinePythonDenial(command) {
  const text = withoutHeredocBodies(command);
  const PREFIX_WORD = /^(?:[A-Za-z_]\w*\+?=[\s\S]*|command|exec|nohup|time|if|then|elif|else|while|until|do|!|\{)$/;
  let denied = false;
  let at = 0;

  function check(items) {
    if (denied) return;
    let start = 0;
    while (start < items.length) {
      const value = items[start].value;
      if (value === "sudo" || value === "env") {
        start += 1;
        while (start < items.length && items[start].value.startsWith("-")) start += 1;
      } else if (PREFIX_WORD.test(value)) {
        start += 1;
      } else {
        break;
      }
    }
    const rest = items.slice(start);
    if (rest.length === 0) return;
    const name = programName(rest[0].value);
    if (name !== "python" && name !== "python3" && !/^python3\.\d+$/.test(name)) return;
    for (let index = 1; index < rest.length; index += 1) {
      if (rest[index].value !== "-c") continue;
      const code = rest[index + 1];
      if (!code) return;
      if (code.raw.indexOf("\n") >= 0 || code.raw.indexOf("\r") >= 0 || code.raw.indexOf("\\") >= 0) {
        denied = true;
      }
      return;
    }
  }

  function scanList(closer) {
    let items = [];
    let word = null;
    let raw = "";
    let quote = null;

    function endWord() {
      if (word !== null) items.push({ value: word, raw });
      word = null;
      raw = "";
    }
    function endCommand() {
      endWord();
      if (items.length > 0) check(items);
      items = [];
    }

    while (at < text.length) {
      const char = text[at];
      const next = text[at + 1] || "";
      if (quote === "'") {
        raw += char;
        if (char === "'") quote = null;
        else word += char;
        at += 1;
      } else if (char === "\\") {
        if (next === "\n") {
          at += 2;
        } else {
          raw += char + next;
          word = (word || "") + next;
          at += 2;
        }
      } else if (!quote && char === closer) {
        at += 1;
        break;
      } else if (quote) {
        raw += char;
        if (char === quote) quote = null;
        else word += char;
        at += 1;
      } else if (char === "'" || char === '"') {
        quote = char;
        word = word || "";
        raw += char;
        at += 1;
      } else if (char === "\u0060" || text.startsWith("$(", at)) {
        word = word || "";
        raw += char;
        at += char === "$" ? 2 : 1;
        scanList(char === "$" ? ")" : "\u0060");
      } else if (char === "#" && word === null) {
        while (at < text.length && text[at] !== "\n") at += 1;
      } else if (char === "(") {
        at += 1;
        scanList(")");
      } else if (";\n\r|)".indexOf(char) >= 0
        || (char === "&" && !/[<>]/.test(text[at - 1] || "") && text[at + 1] !== ">")) {
        endCommand();
        at += 1;
      } else if (char === " " || char === "\t") {
        endWord();
        at += 1;
      } else {
        word = (word || "") + char;
        raw += char;
        at += 1;
      }
    }
    endCommand();
  }

  scanList(null);
  if (!denied) return undefined;
  return "인라인 파이썬 -c 인자에 줄바꿈이나 백슬래시가 든 코드는 막혀 있습니다. 임시 .py 파일로 저장해 실행하거나 heredoc(python3 - <<'EOF')으로 넘기세요.";
}`;

export const inlinePythonDenial = new Function(
  `${PROCESS_KILL_DENIAL_SOURCE}\n${INLINE_PYTHON_DENIAL_SOURCE}\nreturn inlinePythonDenial;`,
)() as (command: string) => string | undefined;
