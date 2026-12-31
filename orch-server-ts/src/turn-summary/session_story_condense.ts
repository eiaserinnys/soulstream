import { isRecord } from "@soulstream/wire-schema/json-record";
import type {
  CodexExecGenerateOptions,
} from "./codex_exec_turn_summarizer.js";
import { errorCodeOf, errorMessageOf } from "./error_chain.js";
import {
  markerOrderStats,
  type SessionStoryOutput,
} from "./session_story_output.js";
import type {
  TurnSummaryConfig,
  TurnSummaryLogger,
} from "./turn_summary_config.js";
import type {
  TurnSummaryResult,
  TurnSummaryUsage,
} from "./turn_summarizer.js";

const CONDENSE_THRESHOLD_FACTOR = 1.2;
const STORY_MARKER_PATTERN = /\[T\d+(?:-T\d+)?\]/g;

export const STORY_CONDENSE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["narrative"],
  properties: {
    narrative: {
      type: "string",
      pattern: "\\[T\\d+(?:-T\\d+)?\\]",
    },
  },
} as const;

type CondenseGenerator = {
  generate(
    prompt: string,
    config: TurnSummaryConfig,
    options?: CodexExecGenerateOptions,
  ): Promise<TurnSummaryResult>;
};

export type StoryCondenseOutcome = {
  readonly narrative: string;
  readonly latencyMs: number;
  readonly usage?: TurnSummaryUsage;
  readonly condensedFromChars?: number;
};

export async function condenseSessionStory(input: {
  readonly generator: CondenseGenerator;
  readonly output: SessionStoryOutput;
  readonly config: TurnSummaryConfig;
  readonly sessionId: string;
  readonly foldKind: string;
  readonly logger: TurnSummaryLogger;
}): Promise<StoryCondenseOutcome> {
  const original = input.output.narrative;
  const originalChars = Array.from(original).length;
  const narrativeMaxChars = input.config.storyNarrativeMaxChars;
  if (originalChars <= narrativeMaxChars * CONDENSE_THRESHOLD_FACTOR) {
    return { narrative: original, latencyMs: 0 };
  }
  const prompt = buildCondensePrompt(original, originalChars, narrativeMaxChars);
  let result: TurnSummaryResult;
  try {
    result = await input.generator.generate(
      prompt,
      { ...input.config, timeoutMs: input.config.storyTimeoutMs },
      { maxAttempts: 1, outputSchema: STORY_CONDENSE_OUTPUT_SCHEMA },
    );
  } catch (error) {
    warnCondenseFailure(input, {
      reason: "request_failed",
      errorCode: errorCodeOf(error),
      error: errorMessageOf(error),
    });
    return { narrative: original, latencyMs: 0 };
  }
  const callResult = {
    latencyMs: result.latencyMs,
    ...(result.usage === undefined ? {} : { usage: result.usage }),
  };
  try {
    const narrative = parseCondensedNarrative(result.content);
    if (Array.from(narrative).length >= originalChars) {
      warnCondenseFailure(input, { reason: "not_shorter" });
      return { narrative: original, ...callResult };
    }
    return { narrative, condensedFromChars: originalChars, ...callResult };
  } catch (error) {
    warnCondenseFailure(input, {
      reason: "invalid_structured_output",
      errorCode: errorCodeOf(error),
      error: errorMessageOf(error),
    });
    return { narrative: original, ...callResult };
  }
}

export function buildCondensePrompt(
  narrative: string,
  narrativeChars: number,
  narrativeMaxChars: number,
): string {
  const excessChars = narrativeChars - narrativeMaxChars;
  return [
    `아래 줄거리는 공백 포함 ${narrativeChars}자로 ${narrativeMaxChars}자보다 ${excessChars}자 길다. ${excessChars}자쯤 덜어내 ${narrativeMaxChars}자 안팎으로 다시 쓴다.`,
    "글자 수는 코드가 덩어리마다 재어 아래에 적었다. 직접 세지 말고, 이 수를 보고 어느 덩어리에서 얼마를 덜어낼지 먼저 정한다.",
    "덜어내는 순서는 이렇다.",
    "1. 끝난 일의 경위와 중간 과정을 빼고 결과와 지금 상태만 남긴다. 이어진 턴은 한 덩어리로 합쳐 [T시작-T끝]으로 표시한다. 최근 턴도 이렇게 줄인다. 같은 일의 상태가 두 번 나오면 나중 것만 남긴다.",
    "2. 같은 대상을 가리키는 식별자가 여럿이면 다시 찾을 수 있는 하나만 남긴다.",
    "3. 그래도 넘치면 오래된 덩어리에서 이미 끝났거나 뒤의 결정으로 바뀐 항목, 한 번의 일에만 걸렸던 항목부터 뺀다.",
    "모델 선정, 정책, 보안에 관한 결정, 금지 사항, 사용자의 결정, 아직 확정되지 않았거나 끝나지 않은 일은 뜻을 바꾸지 않고 남긴다. 줄거리에 없는 내용을 더하지 않는다.",
    "",
    "[덩어리별 글자 수]",
    ...narrativeChunkLines(narrative),
    "",
    "[줄거리]",
    narrative,
  ].join("\n");
}

function narrativeChunkLines(narrative: string): string[] {
  const lines: string[] = [];
  let cursor = 0;
  for (const match of narrative.matchAll(STORY_MARKER_PATTERN)) {
    const end = match.index + match[0].length;
    const chunk = narrative.slice(cursor, end).trim();
    lines.push(`${match[0]} ${Array.from(chunk).length}자`);
    cursor = end;
  }
  const tail = narrative.slice(cursor).trim();
  if (tail.length > 0) {
    lines.push(`표시 없는 끝부분 ${Array.from(tail).length}자`);
  }
  return lines;
}

function parseCondensedNarrative(content: string): string {
  const value = JSON.parse(content) as unknown;
  if (!isRecord(value)) {
    throw new Error("condensed story output must be an object");
  }
  const narrative = typeof value.narrative === "string"
    ? value.narrative.trim()
    : "";
  if (narrative.length === 0) {
    throw new Error("condensed story output requires a narrative string");
  }
  if (markerOrderStats(narrative).markerCount === 0) {
    throw new Error("condensed narrative contains no parseable turn marker");
  }
  return narrative;
}

function warnCondenseFailure(
  input: {
    readonly logger: TurnSummaryLogger;
    readonly sessionId: string;
    readonly foldKind: string;
  },
  details: Record<string, unknown>,
): void {
  input.logger.warn(
    {
      sessionId: input.sessionId,
      foldKind: input.foldKind,
      ...details,
    },
    "Session story condense failed",
  );
}
