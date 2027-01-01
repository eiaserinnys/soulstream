import type { SessionStoryTurnSummary } from "@soulstream/mcp-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { TurnSummaryConfig, TurnSummaryLogger } from "./turn_summary_config.js";
import type { StoryEdit } from "./session_story_edits.js";

const MARKER_PATTERN = /\[T(\d+)(?:-T(\d+))?\]/g;

export const STORY_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["edits", "append", "highlight"],
  properties: {
    edits: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["evidence", "find", "replace"],
        properties: {
          evidence: { type: "string" },
          find: { type: "string" },
          replace: { type: "string" },
        },
      },
    },
    append: { type: "string" },
    highlight: { type: "string" },
  },
} as const;

export function markerOrderStats(narrative: string): {
  readonly markerCount: number;
  readonly inversionPairs: number;
} {
  const starts = [...narrative.matchAll(MARKER_PATTERN)]
    .map((match) => Number(match[1]));
  let inversionPairs = 0;
  for (let left = 0; left < starts.length; left += 1) {
    for (let right = left + 1; right < starts.length; right += 1) {
      if ((starts[left] ?? 0) > (starts[right] ?? 0)) inversionPairs += 1;
    }
  }
  return { markerCount: starts.length, inversionPairs };
}

export function buildSessionStoryPrompt(
  instruction: string,
  existingNarrative: string | null,
  summaries: readonly SessionStoryTurnSummary[],
): string {
  const narrative = existingNarrative?.trim() || "(아직 접힌 줄거리 없음)";
  const turns = summaries
    .map((summary) => `[T${summary.turnNumber}] ${summary.content}`)
    .join("\n");
  const pieceLimit = Math.min(summaries.length + 2, 20);
  return [
    instruction,
    `append는 구절 ${pieceLimit}개 안팎까지 쓴다. 한 구절은 60자 안팎으로 쓰되, 결정과 금지에 붙은 조건을 빼면서까지 줄이지는 않는다. 사용자의 결정, 정책, 금지는 이 수에 넣지 않는다. 넘칠 것 같으면 이미 끝난 일의 경과부터 뺀다. 글자 수는 코드가 재므로 세지 않는다.`,
    "다 쓴 뒤, 새 턴 요약에서 달라졌는데 옛 상태로 남은 구절이 없는지, evidence에 나오지 않은 일을 함께 지우지 않았는지, 덧붙인 글에서 조건이나 주어가 빠지지 않았는지 한 번 확인한다.",
    "",
    "[기존 줄거리]",
    narrative,
    "",
    "[새 턴 요약]",
    turns,
  ].join("\n");
}

export type SessionStoryWriteOutput = {
  readonly edits: readonly StoryEdit[];
  readonly append: string;
  readonly highlight: string;
};

export function parseSessionStoryOutput(content: string): SessionStoryWriteOutput {
  const value = JSON.parse(content) as unknown;
  if (!isRecord(value)) throw new Error("story output must be an object");
  if (!Array.isArray(value.edits)) {
    throw new Error("story output requires an edits array");
  }
  const edits = value.edits.map((item): StoryEdit => {
    if (!isRecord(item)) throw new Error("story edit must be an object");
    return {
      evidence: stringField(item.evidence, "evidence"),
      find: stringField(item.find, "find"),
      replace: stringField(item.replace, "replace"),
    };
  });
  return {
    edits,
    append: stringField(value.append, "append").trim(),
    highlight: stringField(value.highlight, "highlight").trim(),
  };
}

export function assertStoryWriteShape(
  joined: string,
  append: string,
  highlight: string,
): void {
  if (append.length > 0 && markerOrderStats(append).markerCount === 0) {
    throw new Error("story append contains no parseable turn marker");
  }
  if (markerOrderStats(joined).markerCount === 0) {
    throw new Error("story narrative contains no parseable turn marker");
  }
  if (highlight.length === 0) {
    throw new Error("story highlight is empty");
  }
  if (markerOrderStats(highlight).markerCount > 0) {
    throw new Error("story highlight must not contain turn markers");
  }
}

export type SessionStoryOutput = {
  readonly narrative: string;
  readonly highlight: string;
};

export function observeOutputShape(
  output: SessionStoryOutput,
  config: TurnSummaryConfig,
  sessionId: string,
  logger: TurnSummaryLogger,
): void {
  const highlightSentenceCount = countSentences(output.highlight);
  const narrativeChars = Array.from(output.narrative).length;
  if (
    narrativeChars > config.storyNarrativeMaxChars ||
    highlightSentenceCount < 5 ||
    highlightSentenceCount > 6
  ) {
    logger.debug?.(
      {
        sessionId,
        narrativeChars,
        narrativeMaxChars: config.storyNarrativeMaxChars,
        highlightSentenceCount,
      },
      "Session story output exceeds advisory shape",
    );
  }
}

function stringField(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new Error(`story output requires a ${name} string`);
  }
  return value;
}

function countSentences(value: string): number {
  return value
    .split(/(?<=[.!?。！？])\s*/)
    .filter((sentence) => sentence.trim().length > 0)
    .length;
}
