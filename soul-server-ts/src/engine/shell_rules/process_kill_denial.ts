/**
 * 이름이나 명령줄 패턴으로 프로세스를 끄는 셸 명령의 판정.
 * Codex 게이트와 Gemini 게이트는 별도 node 프로세스라 이 소스를 그대로 끼워 넣고,
 * Claude 훅은 같은 소스를 평가한 함수를 부른다.
 */
export const PROCESS_KILL_DENIAL_SOURCE = String.raw`function withoutHeredocBodies(text) {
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

function programName(word) {
  return word.replace(/^.*\//, "").replace(/\.exe$/i, "");
}

function withoutPrefixWords(words) {
  let index = 0;
  while (index < words.length) {
    if (words[index] === "sudo" || words[index] === "env") {
      index += 1;
      while (index < words.length && words[index].startsWith("-")) index += 1;
    } else if (/^(?:[A-Za-z_]\w*\+?=[\s\S]*|command|exec|nohup|time|if|then|elif|else|while|until|do|!|\{)$/.test(words[index])) {
      index += 1;
    } else {
      break;
    }
  }
  return words.slice(index);
}

function killsByPattern(text) {
  let at = 0;
  let found = false;

  function scanList(closer) {
    let words = [];
    let word = null;
    let quote = null;
    let argumentLooksUpPids = false;
    let pipedFromPidLookup = false;
    let looksUpPids = false;

    function endWord() {
      if (word !== null) words.push(word);
      word = null;
    }

    function endCommand(piped) {
      endWord();
      if (words.length === 0) return;
      const [first = "", ...args] = withoutPrefixWords(words);
      const name = programName(first);
      const lookup = name === "pgrep" || name === "pidof";
      if (name === "pkill" || name === "killall"
        || (name === "taskkill" && args.some(arg => /^\/\/?im$/i.test(arg)))
        || (name === "kill" && argumentLooksUpPids)
        || (name === "xargs" && pipedFromPidLookup && args.some(arg => programName(arg) === "kill"))) {
        found = true;
      }
      looksUpPids = looksUpPids || lookup || argumentLooksUpPids;
      pipedFromPidLookup = piped && (pipedFromPidLookup || lookup);
      words = [];
      argumentLooksUpPids = false;
    }

    while (at < text.length) {
      const char = text[at];
      if (quote === "'") {
        if (char === "'") quote = null;
        else word += char;
        at += 1;
      } else if (char === "\\") {
        const next = text[at + 1] ?? "";
        if (next !== "\n") word = (word ?? "") + next;
        at += 2;
      } else if (!quote && char === closer) {
        at += 1;
        break;
      } else if (char === "\u0060" || text.startsWith("$(", at)) {
        word = word ?? "";
        at += char === "$" ? 2 : 1;
        if (scanList(char === "$" ? ")" : "\u0060")) argumentLooksUpPids = true;
      } else if (quote) {
        if (char === quote) quote = null;
        else word += char;
        at += 1;
      } else if (char === "'" || char === '"') {
        quote = char;
        word = word ?? "";
        at += 1;
      } else if (char === "#" && word === null) {
        while (at < text.length && text[at] !== "\n") at += 1;
      } else if (char === "(") {
        at += 1;
        if (scanList(")")) looksUpPids = true;
      } else if (";\n\r|)".includes(char)
        || (char === "&" && !/[<>]/.test(text[at - 1] ?? "") && text[at + 1] !== ">")) {
        endCommand(char === "|" && text[at + 1] !== "|");
        at += 1;
      } else if (char === " " || char === "\t") {
        endWord();
        at += 1;
      } else {
        word = (word ?? "") + char;
        at += 1;
      }
    }
    endCommand(false);
    return looksUpPids;
  }

  scanList(null);
  return found;
}

function processKillDenial(command) {
  if (!killsByPattern(withoutHeredocBodies(command))) return undefined;
  return "이름이나 명령줄 패턴으로 프로세스를 끄는 명령은 막혀 있습니다. 띄울 때 받은 PID로 kill <PID>를 쓰세요. PID를 잃었으면 끄지 말고 남은 프로세스의 PID와 명령줄을 보고하세요.";
}`;

export const processKillDenial = new Function(
  `${PROCESS_KILL_DENIAL_SOURCE}\nreturn processKillDenial;`,
)() as (command: string) => string | undefined;
