import type { SessionStoryTurnSummary } from "@soulstream/mcp-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { TurnSummaryConfig, TurnSummaryLogger } from "./turn_summary_config.js";

const MARKER_PATTERN = /\[T(\d+)(?:-T(\d+))?\]/g;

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
  narrativeMaxChars: number,
  existingNarrative: string | null,
  summaries: readonly SessionStoryTurnSummary[],
): string {
  const narrative = existingNarrative?.trim() || "(아직 접힌 줄거리 없음)";
  const turns = summaries
    .map((summary) => `[T${summary.turnNumber}] ${summary.content}`)
    .join("\n");
  return [
    instruction,
    `narrative는 공백 포함 ${narrativeMaxChars}자 안팎까지 쓴다. 넘칠 것 같으면 오래된 턴의 이미 끝난 경과부터 더 줄인다. 글자 수는 저장할 때 코드가 재어 넘치면 따로 줄이므로 직접 세지 않는다.`,
    "그 대신 내용을 점검한다. 쓰기 전에 기존 줄거리와 새 턴 요약에서 앞으로도 지켜야 하는 조건, 금지 사항, 사용자의 결정, 아직 확정되지 않았거나 끝나지 않은 일을 골라 두고, 다 쓴 뒤 빠지거나 뜻이 바뀐 것이 없는지 한 번 확인한다.",
    "기존 줄거리에 적힌 일의 상태가 새 턴 요약에서 달라졌으면 옛 상태와 틀린 것으로 드러난 추정을 지우고 지금 상태 하나로 고쳐 쓴다. 결정의 번복 이력은 남긴다. 제안, 추정, 확인을 기다리는 일은 확정된 것처럼 쓰지 않고, 원문에 없는 원인이나 순서로 잇지 않는다.",
    "",
    "[기존 줄거리]",
    narrative,
    "",
    "[새 턴 요약]",
    turns,
  ].join("\n");
}

export type SessionStoryOutput = {
  readonly narrative: string;
  readonly highlight: string;
};

export function parseSessionStoryOutput(content: string): SessionStoryOutput {
  const value = JSON.parse(content) as unknown;
  if (!isRecord(value)) throw new Error("story output must be an object");
  const narrative = stringValue(value.narrative);
  const highlight = stringValue(value.highlight);
  if (narrative === null || highlight === null) {
    throw new Error("story output requires narrative and highlight strings");
  }
  if (markerOrderStats(narrative).markerCount === 0) {
    throw new Error("story narrative contains no parseable turn marker");
  }
  if (markerOrderStats(highlight).markerCount > 0) {
    throw new Error("story highlight must not contain turn markers");
  }
  return { narrative, highlight };
}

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

function countSentences(value: string): number {
  return value
    .split(/(?<=[.!?。！？])\s*/)
    .filter((sentence) => sentence.trim().length > 0)
    .length;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}
