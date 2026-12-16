import { PROCESS_KILL_DENIAL_SOURCE } from "./process_kill_denial.js";

/** Requires withoutHeredocBodies, programName from PROCESS_KILL_DENIAL_SOURCE. */
export const DETACHED_EXECUTION_DENIAL_SOURCE = String.raw`function detachedExecutionDenial(command) {
  const text = withoutHeredocBodies(command);
  const PREFIX_WORD = /^(?:[A-Za-z_]\w*\+?=[\s\S]*|command|exec|time|if|then|elif|else|while|until|do|!|\{)$/;
  const DETACHING = ["nohup", "setsid", "disown"];
  let denied = false;
  let at = 0;

  function check(words) {
    if (denied) return;
    let start = 0;
    while (start < words.length) {
      const value = words[start];
      if (value === "sudo" || value === "env") {
        start += 1;
        while (start < words.length && words[start].startsWith("-")) start += 1;
      } else if (PREFIX_WORD.test(value)) {
        start += 1;
      } else {
        break;
      }
    }
    if (start < words.length && DETACHING.indexOf(programName(words[start])) >= 0) denied = true;
  }

  function scanList(closer) {
    let words = [];
    let word = null;
    let quote = null;

    function endWord() {
      if (word !== null) words.push(word);
      word = null;
    }
    function endCommand() {
      endWord();
      if (words.length > 0) check(words);
      words = [];
    }

    while (at < text.length) {
      const char = text[at];
      if (quote === "'") {
        if (char === "'") quote = null;
        else word += char;
        at += 1;
      } else if (char === "\\") {
        const next = text[at + 1] || "";
        if (next !== "\n") word = (word || "") + next;
        at += 2;
      } else if (!quote && char === closer) {
        at += 1;
        break;
      } else if (char === "\u0060" || text.startsWith("$(", at)) {
        word = word || "";
        at += char === "$" ? 2 : 1;
        scanList(char === "$" ? ")" : "\u0060");
      } else if (quote) {
        if (char === quote) quote = null;
        else word += char;
        at += 1;
      } else if (char === "'" || char === '"') {
        quote = char;
        word = word || "";
        at += 1;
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
        at += 1;
      }
    }
    endCommand();
  }

  scanList(null);
  if (!denied) return undefined;
  return "nohup, setsid, disown으로 명령을 뒤로 떼어 놓는 실행은 막혀 있습니다. foreground로 실행하고, 띄울 때 받은 PID를 기록하세요.";
}`;

export const detachedExecutionDenial = new Function(
  `${PROCESS_KILL_DENIAL_SOURCE}\n${DETACHED_EXECUTION_DENIAL_SOURCE}\nreturn detachedExecutionDenial;`,
)() as (command: string) => string | undefined;
