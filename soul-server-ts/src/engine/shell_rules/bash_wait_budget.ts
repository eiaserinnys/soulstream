import { PROCESS_KILL_DENIAL_SOURCE } from "./process_kill_denial.js";

const MAX_WAIT_SECONDS = 570;
const TOOL_TIMEOUT_MARGIN_SECONDS = 10;
const MILLISECOND_LOOKING_TIMEOUT = 1000;
const UNIT_SECONDS: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600 };
const CONTROL_WORD = /^(?:if|then|elif|else|while|until|do|!|\{)$/;
const SKIPPED_WORD = /^(?:env|exec|[A-Za-z_]\w*\+?=[\s\S]*)$/;

const withoutHeredocBodies = new Function(
  `${PROCESS_KILL_DENIAL_SOURCE}\nreturn withoutHeredocBodies;`,
)() as (text: string) => string;

type Wait = { seconds: number; items: string[] };
type Pipeline = string[][];

const NO_WAIT: Wait = { seconds: 0, items: [] };

export function bashWaitBudgetDenial(command: string, toolTimeoutMs?: number): string | undefined {
  const toolTimeoutSeconds = toolTimeoutMs === undefined ? undefined : toolTimeoutMs / 1000;
  const toolLimit = toolTimeoutSeconds === undefined ? undefined : toolTimeoutSeconds - TOOL_TIMEOUT_MARGIN_SECONDS;
  const limit = toolLimit === undefined ? MAX_WAIT_SECONDS : Math.min(MAX_WAIT_SECONDS, toolLimit);
  const { seconds, items } = scriptWait(command);
  if (seconds === 0 || seconds <= limit) return undefined;
  const found = `(센 항목: ${items.join(", ")})`;
  if (toolLimit !== undefined && toolLimit < MAX_WAIT_SECONDS) {
    return `이 Bash 호출의 대기 상한 합계 ${seconds}초가 Bash timeout ${toolTimeoutSeconds}초에서 여유 ${TOOL_TIMEOUT_MARGIN_SECONDS}초를 뺀 ${toolLimit}초를 넘습니다${found}. Bash timeout을 합계보다 ${TOOL_TIMEOUT_MARGIN_SECONDS}초 이상 크게(최대 600000) 주고, 합계가 ${MAX_WAIT_SECONDS}초를 넘으면 호출을 나눠 하나씩 부르세요.`;
  }
  return `이 Bash 호출의 대기 상한 합계 ${seconds}초가 한 호출 한도 ${MAX_WAIT_SECONDS}초를 넘습니다${found}. 오래 걸리는 명령은 Bash 호출을 나눠 하나씩 부르고, Bash timeout은 대기 상한보다 ${TOOL_TIMEOUT_MARGIN_SECONDS}초 넉넉히 주세요.`;
}

function scriptWait(script: string): Wait {
  let loopDepth = 0;
  let total = NO_WAIT;
  for (const pipeline of splitPipelines(withoutHeredocBodies(script))) {
    let longest = NO_WAIT;
    for (const words of pipeline) {
      let start = 0;
      while (start < words.length && CONTROL_WORD.test(words[start]!)) {
        if (words[start] === "do") loopDepth += 1;
        start += 1;
      }
      if (words[start] === "done") loopDepth -= 1;
      const wait = repeated(commandWait(words.slice(start)), Math.max(1, 2 ** loopDepth));
      if (wait.seconds > longest.seconds) longest = wait;
    }
    total = added(total, longest);
  }
  return total;
}

function commandWait(words: string[]): Wait {
  const start = words.findIndex((word) => !SKIPPED_WORD.test(word));
  if (start < 0) return NO_WAIT;
  const [name, ...args] = words.slice(start);
  if (name === "timeout") return timeoutWait(args);
  if (name === "sleep") return durationWait("sleep", args[0]);
  if ((name === "bash" || name === "sh") && args[0] === "-c") return scriptWait(args[1] ?? "");
  return timeoutOptionWait(args);
}

function timeoutWait(args: string[]): Wait {
  let at = 0;
  while (args[at]?.startsWith("-")) at += /^(?:-k|-s|--kill-after|--signal)$/.test(args[at]!) ? 2 : 1;
  const outer = durationWait("timeout", args[at]);
  const inner = commandWait(args.slice(at + 1));
  const innerEndsFirst = inner.seconds > 0 && inner.seconds <= outer.seconds;
  return outer.seconds === 0 || innerEndsFirst ? inner : outer;
}

function durationWait(label: string, duration: string | undefined): Wait {
  const match = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(duration ?? "");
  if (!match) return NO_WAIT;
  return { seconds: Number(match[1]) * UNIT_SECONDS[match[2]!]!, items: [`${label} ${duration}`] };
}

function timeoutOptionWait(args: string[]): Wait {
  return args.reduce((total, arg, at) => {
    const value = arg === "--timeout" ? args[at + 1] : /^--timeout=(.*)$/.exec(arg)?.[1];
    if (!value || !/^\d+$/.test(value) || Number(value) >= MILLISECOND_LOOKING_TIMEOUT) return total;
    return added(total, { seconds: Number(value), items: [`--timeout ${value}`] });
  }, NO_WAIT);
}

function added(left: Wait, right: Wait): Wait {
  return { seconds: left.seconds + right.seconds, items: [...left.items, ...right.items] };
}

function repeated(wait: Wait, times: number): Wait {
  if (times === 1) return wait;
  return { seconds: wait.seconds * times, items: wait.items.map((item) => `${item} x${times}`) };
}

function splitPipelines(text: string): Pipeline[] {
  const pipelines: Pipeline[] = [];
  let pipeline: Pipeline = [];
  let words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  let awaitingPipeMember = false;

  function endWord(): void {
    if (word !== undefined) words.push(word);
    word = undefined;
  }

  function endCommand(): void {
    endWord();
    if (words.length > 0) {
      pipeline.push(words);
      awaitingPipeMember = false;
    }
    words = [];
  }

  function endPipeline(): void {
    endCommand();
    if (pipeline.length > 0) pipelines.push(pipeline);
    pipeline = [];
  }

  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    const next = text[at + 1] ?? "";
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
    } else if (char === "\\") {
      if (next !== "\n") word = (word ?? "") + next;
      at += 1;
    } else if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (char === "#" && word === undefined) {
      while (at + 1 < text.length && text[at + 1] !== "\n") at += 1;
    } else if (char === ";" || (char === next && (char === "&" || char === "|"))) {
      endPipeline();
      if (char !== ";") at += 1;
    } else if (char === "|" || (char === "&" && !/[<>]/.test(text[at - 1] ?? "") && next !== ">")) {
      endCommand();
      awaitingPipeMember = true;
    } else if (char === "\n") {
      endCommand();
      if (!awaitingPipeMember) endPipeline();
    } else if (char === "(" || char === ")" || char === "`") {
      endCommand();
    } else if (char === " " || char === "\t" || char === "\r") {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endPipeline();
  return pipelines;
}
