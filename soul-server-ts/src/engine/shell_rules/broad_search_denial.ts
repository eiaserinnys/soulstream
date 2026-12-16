import { PROCESS_KILL_DENIAL_SOURCE } from "./process_kill_denial.js";

/** Requires withoutHeredocBodies, withoutPrefixWords, programName from PROCESS_KILL_DENIAL_SOURCE. */
export const BROAD_SEARCH_DENIAL_SOURCE = String.raw`function broadSearchDenial(command, home) {
  const homeValue = home !== undefined
    ? home
    : (typeof process !== "undefined" && process.env ? process.env.HOME : undefined);
  const homeBrace = "$" + "{HOME}";

  function singleChild(rest) {
    return rest.length > 0 && rest.indexOf("/") < 0;
  }

  function stripSlashes(value) {
    let path = value;
    while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
    return path;
  }

  function isBroadPath(rawPath) {
    const path = stripSlashes(rawPath);
    if (path === "/" || path === "/home" || path === "/mnt") return true;
    if (path.length === 6 && path.startsWith("/mnt/")) return true;
    if (!homeValue) return false;
    const homeRoot = stripSlashes(homeValue);
    if (path === "~" || path === "$HOME" || path === homeBrace || path === homeRoot) return true;
    if (path.startsWith("~/") && singleChild(path.slice(2))) return true;
    if (path.startsWith("$HOME/") && singleChild(path.slice(6))) return true;
    if (path.startsWith(homeBrace + "/") && singleChild(path.slice(homeBrace.length + 1))) return true;
    if (homeRoot.length > 1 && path.startsWith(homeRoot + "/") && singleChild(path.slice(homeRoot.length + 1))) return true;
    return false;
  }

  function findDenies(args) {
    let index = 0;
    while (index < args.length && args[index].startsWith("-")) index += 1;
    const paths = [];
    while (index < args.length && !args[index].startsWith("-")) {
      paths.push(args[index]);
      index += 1;
    }
    if (args.some(arg => arg === "-maxdepth" || arg.startsWith("-maxdepth="))) return false;
    return paths.some(isBroadPath);
  }

  function grepDenies(args) {
    let recursive = false;
    let patternSeen = false;
    const files = [];
    let index = 0;
    while (index < args.length) {
      const arg = args[index];
      if (arg === "--") {
        index += 1;
        while (index < args.length) {
          if (patternSeen) files.push(args[index]);
          else patternSeen = true;
          index += 1;
        }
        break;
      }
      if (arg.startsWith("--")) {
        if (arg === "--recursive") recursive = true;
        else if (arg === "--regexp" || arg === "--file") {
          patternSeen = true;
          index += 2;
          continue;
        } else if (arg === "--include" || arg === "--exclude" || arg === "--exclude-dir"
          || arg === "--exclude-from" || arg === "--label" || arg === "--max-count"
          || arg === "--after-context" || arg === "--before-context" || arg === "--context"
          || arg === "--color" || arg === "--colour") {
          index += 2;
          continue;
        }
        index += 1;
        continue;
      }
      if (arg.length > 1 && arg.startsWith("-")) {
        let consumesNext = false;
        for (let pos = 1; pos < arg.length; pos += 1) {
          const flag = arg[pos];
          if (flag === "r" || flag === "R") recursive = true;
          if (flag === "e" || flag === "f") {
            patternSeen = true;
            consumesNext = pos === arg.length - 1;
            break;
          }
          if ("mABCdD".indexOf(flag) >= 0) {
            consumesNext = pos === arg.length - 1;
            break;
          }
        }
        index += consumesNext ? 2 : 1;
        continue;
      }
      if (patternSeen) files.push(arg);
      else patternSeen = true;
      index += 1;
    }
    return recursive && files.some(isBroadPath);
  }

  let denied = false;
  const text = withoutHeredocBodies(command);
  let at = 0;

  function check(words) {
    if (denied) return;
    const rest = withoutPrefixWords(words);
    if (rest.length === 0) return;
    const name = programName(rest[0]);
    const args = rest.slice(1);
    if (name === "find" && findDenies(args)) denied = true;
    if (name === "grep" && grepDenies(args)) denied = true;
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
  return "넓은 경로를 통째로 훑는 명령은 막혀 있습니다. git -C <리포> ls-files | grep이나 git grep으로 좁히거나, 폴더 하나로 좁혀 find <폴더> -maxdepth를 쓰세요.";
}`;

export const broadSearchDenial = new Function(
  `${PROCESS_KILL_DENIAL_SOURCE}\n${BROAD_SEARCH_DENIAL_SOURCE}\nreturn broadSearchDenial;`,
)() as (command: string, home?: string) => string | undefined;
