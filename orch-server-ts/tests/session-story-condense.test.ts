import { describe, expect, it, vi } from "vitest";

import {
  SessionStoryFoldService,
  type SessionStoryGenerator,
} from "../src/turn-summary/session_story_fold_service.js";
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

describe("SessionStoryFoldService story condense", () => {
  it("stores the written narrative once when it stays within 1.2 times the limit", async () => {
    const narrative = `[T1] ${"가".repeat(31)}`;
    const repository = fakeRepository();
    const generator = fakeGeneratorSequence([
      result({ narrative, highlight: "완료." }),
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
      expect.objectContaining({ narrativeChars: 36 }),
      "Session story fold stored",
    );
    expect(info.mock.calls[0]?.[0]).not.toHaveProperty("condensedFromChars");
  });

  it("condenses once when the narrative exceeds 1.2 times the limit", async () => {
    const condensed = "[T1-T2] 줄인 글.";
    const repository = fakeRepository();
    const generator = fakeGeneratorSequence([
      result({
        narrative: LONG_NARRATIVE,
        highlight: "처음 하이라이트.",
        latencyMs: 10,
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
      result({
        content: JSON.stringify({ narrative: condensed }),
        latencyMs: 7,
        usage: { input_tokens: 30, output_tokens: 20 },
      }),
    ]);
    const info = vi.fn();
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: { read: () => CONFIG },
      logger: { debug: vi.fn(), info, warn: vi.fn() },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(2);
    const condensePrompt = generator.generate.mock.calls[1]?.[0] as string;
    expect(condensePrompt).toContain(
      "아래 줄거리는 공백 포함 48자로 30자보다 18자 길다. 18자쯤 덜어내 30자 안팎으로 다시 쓴다.",
    );
    expect(condensePrompt).toContain(
      "[덩어리별 글자 수]\n[T1] 4자\n[T2] 8자\n[T3-T4] 15자\n표시 없는 끝부분 18자\n",
    );
    expect(condensePrompt).toContain(`[줄거리]\n${LONG_NARRATIVE}`);
    expect(generator.generate.mock.calls[1]?.[1]).toMatchObject({
      timeoutMs: CONFIG.storyTimeoutMs,
      model: CONFIG.model,
      reasoningEffort: CONFIG.reasoningEffort,
    });
    expect(generator.generate.mock.calls[1]?.[2]).toMatchObject({ maxAttempts: 1 });
    expect(repository.storeDigest).toHaveBeenCalledWith(
      expect.objectContaining({ narrative: condensed, highlight: "처음 하이라이트." }),
    );
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        modelLatencyMs: 17,
        usage: expect.objectContaining({ input_tokens: 130, output_tokens: 70 }),
        narrativeChars: 13,
        condensedFromChars: 48,
      }),
      "Session story fold stored",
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
    const condensed = "[T1-T2] 줄인 첫 묶음.";
    const secondNarrative = "[T5] 둘째 묶음.";
    const generator = fakeGeneratorSequence([
      result({ narrative: LONG_NARRATIVE, highlight: "처음 하이라이트." }),
      result({ content: JSON.stringify({ narrative: condensed }) }),
      result({ narrative: secondNarrative, highlight: "둘째 하이라이트." }),
    ]);
    const service = new SessionStoryFoldService({
      repository,
      generator,
      configService: { read: () => ({ ...CONFIG, storyFoldMaxBatchesPerRun: 2 }) },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    });

    await service.foldIfNeeded("session-a");

    expect(generator.generate).toHaveBeenCalledTimes(3);
    const secondWritePrompt = generator.generate.mock.calls[2]?.[0] as string;
    expect(secondWritePrompt).toContain(
      `[기존 줄거리]\n${condensed}\n\n[새 턴 요약]`,
    );
    expect(repository.storeDigest).toHaveBeenCalledTimes(2);
    expect(repository.storeDigest.mock.calls[1]?.[0]).toMatchObject({
      narrative: secondNarrative,
    });
  });

  it.each([
    [
      "throws",
      () => Promise.reject(new Error("condense unavailable")),
    ],
    [
      "returns malformed output",
      () => Promise.resolve({
        content: "not json",
        model: "gpt-5.6-luna",
        latencyMs: 4,
        attempts: 1,
      }),
    ],
  ])("stores the original and skips cooldown when the condense call %s", async (_label, condenseResult) => {
    const repository = fakeRepository({ count: 10 });
    repository.countUnfoldedSummaries.mockReset().mockResolvedValue(10);
    const shortNarrative = "[T5] 짧다.";
    const generate = vi.fn()
      .mockResolvedValueOnce(result({ narrative: LONG_NARRATIVE, highlight: "처음 하이라이트." }))
      .mockImplementationOnce(condenseResult)
      .mockResolvedValueOnce(result({ narrative: shortNarrative, highlight: "둘째 하이라이트." }));
    const warn = vi.fn();
    const service = new SessionStoryFoldService({
      repository,
      generator: { generate },
      configService: { read: () => CONFIG },
      logger: { debug: vi.fn(), info: vi.fn(), warn },
    });

    await service.foldIfNeeded("session-a");

    expect(repository.storeDigest).toHaveBeenCalledWith(
      expect.objectContaining({ narrative: LONG_NARRATIVE }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-a", reason: expect.any(String) }),
      "Session story condense failed",
    );

    await service.foldIfNeeded("session-a");

    expect(generate).toHaveBeenCalledTimes(3);
    expect(repository.storeDigest).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("stores the original when the condensed narrative is not shorter", async () => {
    const repository = fakeRepository();
    const generator = fakeGeneratorSequence([
      result({ narrative: LONG_NARRATIVE, highlight: "처음 하이라이트." }),
      result({ content: JSON.stringify({ narrative: LONG_NARRATIVE }) }),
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
      expect.objectContaining({ narrative: LONG_NARRATIVE }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-a", reason: "not_shorter" }),
      "Session story condense failed",
    );
  });
});

function result(options: {
  readonly narrative?: string;
  readonly highlight?: string;
  readonly content?: string;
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
    content: options.content ?? JSON.stringify({
      narrative: options.narrative,
      highlight: options.highlight,
    }),
    model: "gpt-5.6-terra",
    latencyMs: options.latencyMs ?? 10,
    attempts: 1,
    ...(options.usage === undefined ? {} : { usage: options.usage }),
  };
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
