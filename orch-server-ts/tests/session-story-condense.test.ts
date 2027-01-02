import { describe, expect, it, vi } from "vitest";

import {
  SessionStoryFoldService,
  type SessionStoryGenerator,
} from "../src/turn-summary/session_story_fold_service.js";
import {
  applyKeepDrop,
  rebuildStory,
  splitStory,
} from "../src/turn-summary/session_story_pieces.js";
import type { SessionStoryTurnSummary } from "@soulstream/mcp-contract";
import type {
  SessionStoryRepositoryPort,
} from "../src/turn-summary/session_story_repository.js";
import type { TurnSummaryConfig } from
  "../src/turn-summary/turn_summary_config.js";

const CONFIG: TurnSummaryConfig = {
  turnEnabled: true,
  sessionEnabled: true,
  instruction: "턴을 요약하라.",
  storyInstruction: "narrative와 highlight를 JSON으로 반환한다.",
  storyFoldThreshold: 10,
  storyFoldBatchSize: 5,
  storyFoldMaxBatchesPerRun: 1,
  storyCompletedFoldMaxSummaries: 40,
  storyCompletionGraceMs: 1_800_000,
  storyCompletionMinSummaries: 5,
  storyCompletionSweepIntervalMs: 60_000,
  storyNarrativeMaxChars: 30,
  storyTimeoutMs: 90_000,
  fallbackTimeoutMs: 90_000,
  storyFoldFailureCooldownMs: 900_000,
  catchUpIntervalMs: 900_000,
  catchUpWindowHours: 72,
  catchUpMaxJobsPerRound: 100,
  provider: "codex",
  model: "gpt-5.6-luna",
  turnStages: [],
  sessionStages: [],
  reasoningEffort: "high",
  instructionExtractionReasoningEffort: "high",
  timeoutMs: 30_000,
  maxAttempts: 2,
  codexConcurrencyLimit: 2,
  codepointLimit: 6_000,
  historyLimit: 5,
  excludedFolderIds: [],
};

const LONG_NARRATIVE = "[T1] 가나다 [T2] 라마바사아자차 [T3-T4] 카타파하가나다라마바사아자차카타파하";
const LONG_STORY = "[T1] " + "가".repeat(400) + " [T2] " + "나".repeat(400) + " [T3] " + "다".repeat(100);
const CONDENSED_STORY = "나".repeat(400) + " [T3]";

describe("SessionStoryFoldService story condense", () => {
  it("stores the written narrative once when it stays within the limit", async () => {
    const narrative = `[T1] ${"가".repeat(25)}`;
    const repository = fakeRepository();
    const generator = fakeGeneratorSequence([
      writeResult(narrative, "완료."),
    ]);
    const info = vi.fn();
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: { read: () => CONFIG },
      logger: { debug: vi.fn(), info, warn: vi.fn() },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(1);
    expect(repository.storeDigest).toHaveBeenCalledWith(expect.objectContaining({ narrative }));
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ narrativeChars: 30, editCount: 0 }),
      "Session story fold stored",
    );
    expect(info.mock.calls[0]?.[0]).not.toHaveProperty("condensedFromChars");
  });

  it("condenses once with a keep and drop prompt when the narrative exceeds the limit", async () => {
    const config = { ...CONFIG, storyNarrativeMaxChars: 500 };
    const repository = fakeRepository();
    const generator = fakeGeneratorSequence([
      writeResult(LONG_STORY, "처음 하이라이트.", {
        latencyMs: 10,
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
      condenseResult([3], [1, 2, 4], {
        latencyMs: 7,
        usage: { input_tokens: 30, output_tokens: 20 },
      }),
    ]);
    const info = vi.fn();
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: { read: () => config },
      logger: { debug: vi.fn(), info, warn: vi.fn() },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(2);
    const condensePrompt = generator.generate.mock.calls[1]?.[0] as string;
    expect(condensePrompt).toContain("마커로 보아 가장 새로운 20턴 안의 조각은 완료 기록이라도 drop의 뒤쪽에 둔다. 그 안에서는 단순 경과와 카드 상태 변화보다 장애, 약속과 예정 확인, 작업별 결정과 지시를 더 뒤쪽에 두고, 답을 기다리는 질문은 drop의 맨 뒤에 둔다.");
    expect(condensePrompt).toContain(
      `[조각]\n1. [T1]\n2. ${"가".repeat(400)} [T2]\n3. ${"나".repeat(400)} [T3]\n4. ${"다".repeat(100)}`,
    );
    expect(generator.generate.mock.calls[1]?.[1]).toMatchObject({
      timeoutMs: config.storyTimeoutMs,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
    });
    expect(generator.generate.mock.calls[1]?.[2]).toMatchObject({
      maxAttempts: 1,
      outputSchema: expect.objectContaining({ required: ["keep", "drop"] }),
    });
    expect(repository.storeDigest).toHaveBeenCalledWith(
      expect.objectContaining({
        narrative: CONDENSED_STORY,
        highlight: "처음 하이라이트.",
      }),
    );
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        modelLatencyMs: 17,
        usage: expect.objectContaining({ input_tokens: 130, output_tokens: 70 }),
        narrativeChars: 405,
        condensedFromChars: 917,
        editCount: 0,
      }),
      "Session story fold stored",
    );
  });

  it("keeps the new text and drops old pieces first when a fold with an existing narrative condenses", async () => {
    const existingNarrative = `[T1] ${"가".repeat(320)}. [T2] ${"나".repeat(320)}. [T3].`;
    const append = "새 일이 끝났다 [T4].";
    const repository = fakeRepository();
    repository.loadDigest.mockResolvedValue({
      sessionId: "session-a",
      narrative: existingNarrative,
      highlight: "이전 하이라이트.",
      narrativeThroughEventId: 0,
      foldCount: 0,
      version: 0,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    const generator = fakeGeneratorSequence([
      writeResult(append, "완료."),
      condenseResult([], [4, 1, 2, 3]),
    ]);
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: { read: () => ({ ...CONFIG, storyNarrativeMaxChars: 500, storyFoldMaxBatchesPerRun: 1 }) },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(2);
    expect(repository.storeDigest).toHaveBeenCalledWith(expect.objectContaining({
      narrative: "새 일이 끝났다 [T4].",
      highlight: "완료.",
    }));
  });

  it("drops stale keep overflow before recent drop while protecting 1500 characters", () => {
    const kept = "가".repeat(1494) + " [T1] ";
    const recent = "최근 [T30]";
    const story = kept + "경과 [T2] " + recent;
    expect(applyKeepDrop(story, splitStory(story), [1, 2], [3], 1700 + recent.length, "")).toBe(kept + recent);
  });

  it("shares the range maximum across split pieces at the recent window boundary", () => {
    const block = "앞".repeat(300) + "; 뒤 [T15-T25] ";
    const story = block + "경계 [T24] 최신 [T44]";
    const expected = block + "최신 [T44]";
    expect(applyKeepDrop(story, splitStory(story), [], [1, 2, 3], expected.length + 200, "")).toBe(expected);
  });

  it("drops pieces in drop order until reaching the target length and keeps a keep piece even when it is also listed in drop", () => {
    const text = "짧은말. " + "가".repeat(400) + ". " + "나".repeat(400) + ".";

    const result = applyKeepDrop(text, splitStory(text), [1], [1, 2, 3], 606, "");

    expect(result).toBe("짧은말. " + "나".repeat(400) + ".");
  });

  it("drops unlisted pieces after drop and drops unprotected keep pieces from the end last", () => {
    const dropFirst = [
      "가".repeat(749),
      "나".repeat(749),
      "다".repeat(8),
      "라".repeat(8),
      "마".repeat(98),
      "바".repeat(98),
      "사".repeat(600),
    ].join("\n");
    expect(applyKeepDrop(dropFirst, splitStory(dropFirst), [1, 2, 3, 4], [7], 1915, "")).toBe(
      [
        "가".repeat(749),
        "나".repeat(749),
        "다".repeat(8),
        "라".repeat(8),
        "마".repeat(98),
        "바".repeat(98),
      ].join("\n"),
    );

    const relaxingKeep = [
      "가".repeat(749),
      "나".repeat(749),
      "다".repeat(499),
      "라".repeat(499),
      "마".repeat(499),
      "바".repeat(499),
      "사".repeat(499),
    ].join("\n");
    expect(applyKeepDrop(relaxingKeep, splitStory(relaxingKeep), [1, 2, 3, 4], [7], 2199, "")).toBe(
      [
        "가".repeat(749),
        "나".repeat(749),
        "다".repeat(499),
      ].join("\n"),
    );
  });

  it("drops new pieces only after all droppable old pieces are gone and the text is still above the target", () => {
    const oldNarrative = `[T1] ${"가".repeat(300)}. [T2] ${"나".repeat(200)}. [T3].`;
    const append = `${"다".repeat(1100)} [T4].`;
    const joined = `${oldNarrative}\n${append}`;

    const result = applyKeepDrop(joined, splitStory(joined), [2], [1, 3, 4], 1500, append);

    expect(result).toBe(`${"가".repeat(300)}. [T2]`);
  });

  it("treats a piece that mixes old text and the start of the new text as a new piece", () => {
    const oldNarrative = "[T1] 옛 문장. 옛 꼬리";
    const append = "[T2] 새 문장.";
    const joined = `${oldNarrative}\n${append}`;

    const result = applyKeepDrop(joined, splitStory(joined), [], [2, 1], 225, append);

    expect(result).toBe("옛 문장. 옛 꼬리\n[T2] 새 문장.");
  });

  it("moves the marker to the end of the remaining piece when only the marker-bearing piece is dropped", () => {
    const text = "가".repeat(200) + ". " + "나".repeat(200) + ". [T2] " + "다".repeat(20) + ".";

    const result = rebuildStory(splitStory(text), new Set([2]));

    expect(result).toBe("가".repeat(200) + " [T2] " + "다".repeat(20) + ".");
  });

  it.each([
    [
      "throws",
      () => Promise.reject(new Error("condense unavailable")),
    ],
    [
      "returns malformed output",
      () => Promise.resolve(result({ content: "not json" })),
    ],
    [
      "returns no usable piece numbers",
      () => Promise.resolve(result({ content: JSON.stringify({ keep: [9], drop: [] }) })),
    ],
  ])("stores the joined text without cooldown when the condense call %s", async (_label, condenseResult) => {
    const repository = fakeRepository({ count: 10 });
    repository.countUnfoldedSummaries.mockReset().mockResolvedValue(10);
    const generate = vi.fn()
      .mockResolvedValueOnce(writeResult(LONG_NARRATIVE, "처음 하이라이트."))
      .mockImplementationOnce(condenseResult)
      .mockResolvedValueOnce(writeResult("[T5] 짧다.", "둘째 하이라이트."));
    const warn = vi.fn();
    const service = new SessionStoryFoldService({
      repository,
      generator: { generate },
      configService: { read: () => CONFIG },
      logger: { debug: vi.fn(), info: vi.fn(), warn },
    });

    await service.foldIfNeeded("session-a");

    expect(repository.storeDigest).toHaveBeenCalledWith(
      expect.objectContaining({
        narrative: LONG_NARRATIVE,
        highlight: "처음 하이라이트.",
      }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-a",
        foldKind: "batch",
        reason: expect.any(String),
      }),
      "Session story condense failed",
    );

    await service.foldIfNeeded("session-a");

    expect(generate).toHaveBeenCalledTimes(3);
    expect(repository.storeDigest).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("stores the joined text when the condensed result is not shorter", async () => {
    const repository = fakeRepository();
    const generator = fakeGeneratorSequence([
      writeResult(LONG_NARRATIVE, "처음 하이라이트."),
      condenseResult([1, 2, 3, 4], []),
    ]);
    const warn = vi.fn();
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: { read: () => CONFIG },
      logger: { debug: vi.fn(), info: vi.fn(), warn },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(2);
    expect(repository.storeDigest).toHaveBeenCalledWith(
      expect.objectContaining({
        narrative: LONG_NARRATIVE,
        highlight: "처음 하이라이트.",
      }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-a", reason: "not_shorter" }),
      "Session story condense failed",
    );
  });

  it("passes the condensed narrative to the next batch prompt", async () => {
    const firstBatch = practicalSummaryFixture();
    const secondBatch = practicalSummaryFixture().map((summary) => ({
      ...summary,
      eventId: summary.eventId + 100,
      turnNumber: summary.turnNumber + 5,
    }));
    const repository = fakeRepository({
      count: 10,
      afterCount: 10,
      summaries: firstBatch,
    });
    repository.loadUnfoldedSummaries
      .mockResolvedValueOnce(firstBatch)
      .mockResolvedValueOnce(secondBatch);
    const generator = fakeGeneratorSequence([
      writeResult(LONG_STORY, "처음 하이라이트."),
      condenseResult([3], [1, 2, 4]),
      writeResult("[T5] 둘째 묶음.", "둘째 하이라이트."),
    ]);
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: {
        read: () => ({
          ...CONFIG,
          storyNarrativeMaxChars: 500,
          storyFoldMaxBatchesPerRun: 2,
        }),
      },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(3);
    const secondWritePrompt = generator.generate.mock.calls[2]?.[0] as string;
    expect(secondWritePrompt).toContain(
      `[기존 줄거리]\n${CONDENSED_STORY}\n\n[새 턴 요약]`,
    );
    expect(repository.storeDigest).toHaveBeenCalledTimes(2);
    expect(repository.storeDigest.mock.calls[1]?.[0]).toMatchObject({
      narrative: `${CONDENSED_STORY}\n[T5] 둘째 묶음.`,
      highlight: "둘째 하이라이트.",
    });
  });
});

function result(options: {
  readonly content: string;
  readonly latencyMs?: number;
  readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
}): {
  readonly content: string;
  readonly model: string;
  readonly latencyMs: number;
  readonly attempts: number;
  readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
} {
  return {
    content: options.content,
    model: "gpt-5.6-terra",
    latencyMs: options.latencyMs ?? 10,
    attempts: 1,
    ...(options.usage === undefined ? {} : { usage: options.usage }),
  };
}

function writeResult(
  append: string,
  highlight: string,
  options: {
    readonly latencyMs?: number;
    readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
  } = {},
) {
  return result({
    content: JSON.stringify({ edits: [], append, highlight }),
    ...(options.latencyMs === undefined ? {} : { latencyMs: options.latencyMs }),
    ...(options.usage === undefined ? {} : { usage: options.usage }),
  });
}

function condenseResult(
  keep: readonly number[],
  drop: readonly number[],
  options: {
    readonly latencyMs?: number;
    readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
  } = {},
) {
  return result({
    content: JSON.stringify({ keep, drop }),
    ...(options.latencyMs === undefined ? {} : { latencyMs: options.latencyMs }),
    ...(options.usage === undefined ? {} : { usage: options.usage }),
  });
}

function practicalSummaryFixture(): SessionStoryTurnSummary[] {
  return [
    summary(12, 1, "첫 요청", 2, 10),
    summary(24, 2, "고아 발화 뒤 재개", 13, 22),
    summary(31, 3, "인터럽트 이후 방향 변경", 25, 29),
    summary(44, 4, "정책 결정", 35, 41),
    summary(52, 5, "검증 완료", 46, 50),
  ];
}

function summary(
  eventId: number,
  turnNumber: number,
  content: string,
  turnStartEventId: number,
  finalResponseEventId: number,
): SessionStoryTurnSummary {
  return {
    eventId,
    turnNumber,
    content,
    turnStartEventId,
    finalResponseEventId,
    createdAt: new Date(eventId * 1_000),
  };
}

function fakeRepository(options: {
  count: number;
  afterCount?: number;
  totalCount?: number;
  summaries?: SessionStoryTurnSummary[];
} = { count: 10 }) {
  return {
    loadDigest: vi.fn().mockResolvedValue(null),
    countUnfoldedSummaries: vi.fn()
      .mockResolvedValueOnce(options.count)
      .mockResolvedValue(options.afterCount ?? 0),
    countTurnSummaries: vi.fn().mockResolvedValue({
      totalCount: options.totalCount ?? options.count,
      digestedCount: (options.totalCount ?? options.count) - options.count,
      undigestedCount: options.count,
    }),
    loadUnfoldedSummaries: vi.fn().mockResolvedValue(
      options.summaries ?? practicalSummaryFixture(),
    ),
    listCompletedFoldCandidates: vi.fn().mockResolvedValue([]),
    storeDigest: vi.fn().mockResolvedValue(true),
    storeCompletedDigest: vi.fn().mockResolvedValue(true),
  } satisfies Record<keyof SessionStoryRepositoryPort, ReturnType<typeof vi.fn>>;
}

function fakeGeneratorSequence(
  results: readonly ReturnType<typeof result>[],
): SessionStoryGenerator & { generate: ReturnType<typeof vi.fn> } {
  const generate = vi.fn();
  for (const item of results) generate.mockResolvedValueOnce(item);
  return { generate };
}
