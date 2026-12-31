import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { ModelCatalogSchema } from "@soulstream/model-catalog";
import { sampleModelCatalogStore, syntheticModelCatalog } from "./helpers/model_catalog.js";
import { summarySettingsReader } from "./helpers/summary_settings.js";
import { parsePersistentInstructionsApplyPayload, type PersistentInstructionsApplyPayload } from "@soulstream/wire-schema/persistent-session-instructions";

import type { NodeRegistryEvent } from "../src/node/registry.js";
import { RuntimeSessionEventHub } from "../src/runtime/session_event_hub.js";
import type { TurnSummaryRepositoryPort } from
  "../src/turn-summary/turn_summary_repository.js";
import {
  collectTurnSummaryCompleteJobs,
  resolveTurnSummaryEligibility,
  TurnSummaryPipeline,
} from "../src/turn-summary/turn_summary_pipeline.js";
import type { PersistentInstructionCandidate } from "../src/turn-summary/persistent_instruction_extractor.js";
import { TurnSummaryConfigService, type TurnSummaryConfig } from "../src/turn-summary/turn_summary_config.js";
import type { TurnSummaryStartEvidence } from
  "../src/turn-summary/turn_summary_completion_evidence.js";

const modelCatalog = sampleModelCatalogStore();

const CONFIG: TurnSummaryConfig = {
  turnEnabled: true,
  sessionEnabled: true,
  instruction: "한국어 1~3줄로 요약하라.",
  storyInstruction: "마커를 붙인 narrative와 highlight를 JSON으로 반환하라.",
  storyFoldThreshold: 10,
  storyFoldBatchSize: 5,
  storyFoldMaxBatchesPerRun: 4,
  storyCompletedFoldMaxSummaries: 40,
  storyCompletionGraceMs: 1_800_000,
  storyCompletionMinSummaries: 5,
  storyCompletionSweepIntervalMs: 60_000,
  storyNarrativeMaxChars: 1_500,
  storyTimeoutMs: 90_000,
  storyReasoningEffort: "medium",
  fallbackTimeoutMs: 90_000,
  storyFoldFailureCooldownMs: 900_000,
  catchUpIntervalMs: 900_000,
  catchUpWindowHours: 72,
  catchUpMaxJobsPerRound: 100,
  provider: "codex",
  model: "gpt-model-r",
  turnStages: [],
  sessionStages: [],
  reasoningEffort: "high",
  instructionExtractionReasoningEffort: "high",
  timeoutMs: 30_000,
  maxAttempts: 2,
  codexConcurrencyLimit: 2,
  codepointLimit: 6_000,
  historyLimit: 5,
  excludedFolderIds: [
    "055be5a6-1285-48aa-a8a1-59e40fbe59af",
    "9e7baafe-387f-4404-8349-ec994597f4cf",
  ],
};

describe("catalog without default models", () => {
  it("skips the turn summary job without failing and warns once", async () => {
    const document = ModelCatalogSchema.safeParse({
      ...syntheticModelCatalog(),
      persistent_defaults: { fallback_models: [] },
      task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
    });
    const warn = vi.fn();
    const modelCatalog = { snapshot: () => document.data! };
    const summarize = vi.fn();
    const pipeline = new TurnSummaryPipeline({
      repository: fakeRepository(),
      modelCatalog,
      configService: new TurnSummaryConfigService(
        fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), { warn }, modelCatalog,
        summarySettingsReader({ turn: { enabled: true, model_presets: ["preset-a"] }, session: { enabled: true, model_presets: ["preset-a"] } }),
      ),
      summarizer: { summarize },
      eventHub: new RuntimeSessionEventHub(),
      logger: { warn },
    });
    const job = { nodeId: "node-a", sessionId: "session-a", completeEventId: 20 };

    expect(await pipeline.enqueue(job)).toEqual({ status: "skipped", reason: "disabled" });
    expect(await pipeline.enqueue(job)).toEqual({ status: "skipped", reason: "disabled" });
    expect(summarize).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("complete observation", () => {
  it("accepts only durable complete events from the node relay", () => {
    expect(collectTurnSummaryCompleteJobs([
      nodeEvent("node-a", "session-a", { type: "complete", _event_id: 42 }),
      nodeEvent("node-a", "session-a", { type: "complete" }),
      nodeEvent("node-a", "session-a", { type: "assistant_message", _event_id: 41 }),
    ])).toEqual([{
      nodeId: "node-a",
      sessionId: "session-a",
      completeEventId: 42,
    }]);
  });
});

describe("turn summary policy", () => {
  const eligibility = (overrides: Partial<Parameters<typeof resolveTurnSummaryEligibility>[0]> = {}) =>
    resolveTurnSummaryEligibility({
      metadata: [callerInfo("browser")],
      folderId: "allowed-folder",
      excludedFolderIds: CONFIG.excludedFolderIds,
      startEvidence: { kind: "user_message", evidenceState: "complete" },
      ...overrides,
    });

  it("applies internal, first caller, and folder filters in that order", () => {
    const excludedFolder = CONFIG.excludedFolderIds[0] ?? null;

    expect(eligibility({
      metadata: [{ type: "turn_summary_internal" }, callerInfo("agent")],
      folderId: excludedFolder,
    })).toEqual({ include: false, reason: "internal_summary" });
    expect(eligibility({
      metadata: [callerInfo("agent"), callerInfo("browser")],
      folderId: excludedFolder,
    })).toEqual({ include: false, reason: "agent_origin" });
  });

  it("allows agent-origin persistent sessions while keeping ordinary sessions excluded", () => {
    expect(eligibility({ metadata: [callerInfo("agent"), PERSISTENT_SESSION] }))
      .toEqual({ include: true, reason: "user_input" });
    expect(eligibility({ metadata: [callerInfo("agent")] }))
      .toEqual({ include: false, reason: "agent_origin" });
  });

  it.each([
    [[{ type: "turn_summary_internal" }], null, "internal_summary"],
    [[callerInfo("agent")], null, "agent_origin"],
    [[callerInfo("browser")], "055be5a6-1285-48aa-a8a1-59e40fbe59af", "excluded_folder"],
  ])("excludes policies in priority order", (metadata, folderId, reason) => {
    expect(eligibility({ metadata, folderId })).toEqual({ include: false, reason });
  });

  it.each(["browser", "slack", "api", "channel_observer", "llm"])(
    "includes non-agent automatic source %s outside excluded folders",
    (source) => {
      expect(eligibility({ metadata: [callerInfo(source)] }))
        .toEqual({ include: true, reason: "user_input" });
    },
  );

  it.each([
    [
      { kind: "user_message", evidenceState: "complete" },
      { include: true, reason: "user_input" },
    ],
    [
      { kind: "intervention_sent", evidenceState: "complete" },
      { include: true, reason: "intervention" },
    ],
    [
      { kind: "system_notification", evidenceState: "complete" },
      { include: false, reason: "system_notification" },
    ],
    [
      {
        kind: "completion_notification",
        evidenceState: "legacy_missing_relation",
        childSessionId: null,
        currentRevision: null,
        previousCompletedRevision: null,
        currentTerminalStatus: null,
        hasNewExternalInput: null,
      },
      { include: true, reason: "legacy_evidence_missing" },
    ],
    [
      completionEvidence({ currentTerminalStatus: "error" }),
      { include: false, reason: "delegated_terminal_failure" },
    ],
    [
      completionEvidence({ previousCompletedRevision: null }),
      { include: true, reason: "first_delegated_completion" },
    ],
    [
      completionEvidence({ hasNewExternalInput: true }),
      { include: true, reason: "delegated_completion_after_new_input" },
    ],
    [
      completionEvidence({ hasNewExternalInput: false }),
      { include: false, reason: "delegated_completion_without_new_input" },
    ],
  ])("applies the structural eligibility decision table %#", (
    startEvidence,
    expected,
  ) => {
    expect(eligibility({ startEvidence: startEvidence as TurnSummaryStartEvidence })).toEqual(expected);
  });

  it("fails open when previous completed evidence is missing", () => {
    expect(eligibility({
      startEvidence: completionEvidence({
        evidenceState: "legacy_missing_previous_terminal",
        hasNewExternalInput: null,
      }),
    })).toEqual({ include: true, reason: "legacy_evidence_missing" });
  });

  it.each(["claude", "codex"])(
    "applies the same delegated completion policy to a %s parent",
    (backend) => {
      expect(eligibility({
        metadata: { backend, caller_info: { source: "browser" } },
        startEvidence: completionEvidence({ hasNewExternalInput: false }),
      })).toEqual({
        include: false,
        reason: "delegated_completion_without_new_input",
      });
    },
  );
});

describe("TurnSummaryPipeline", () => {
  it.each([false, true])("summarizes a PAS with turn summaries enabled=%s", async (enabled) => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(loadedTurn({
      modelPreset: "claude-sigma",
      metadata: [PERSISTENT_SESSION],
      userText: "요청",
      speaker: { kind: "user", displayName: "사용자", source: "browser", userId: "user" },
    }));
    const config = { ...CONFIG, turnEnabled: enabled, sessionEnabled: enabled };
    const summarize = vi.fn().mockResolvedValue(summaryResult("인계 요약", { model: "model-tango" }));
    const extract = vi.fn().mockResolvedValue([]);
    const foldIfNeeded = vi.fn();
    const { pipeline } = buildPipeline(repository, {
      config, summarize, persistentInstructionExtractor: { extract }, storyFolder: { foldIfNeeded },
    });

    expect(await pipeline.enqueue(COMPLETE_JOB)).toEqual({ status: "stored" });
    const sent = summarize.mock.calls[0]![1];
    if (enabled) expect(sent).toBe(config);
    else expect(sent).toMatchObject({ turnEnabled: true, sessionEnabled: true, turnStages: [{ backend: "claude", model: "model-tango" }] });
    expect(repository.appendSummary).toHaveBeenCalledWith("session-a", expect.objectContaining({ content: "인계 요약" }), expect.any(String));
    expect(extract).toHaveBeenCalledWith(expect.anything(), sent);
    if (enabled) expect(foldIfNeeded).toHaveBeenCalledWith("session-a");
    else expect(foldIfNeeded).toHaveBeenCalledWith("session-a", sent);
  });

  it("uses the original turn settings and enables folding for a PAS when only session summaries are off", async () => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(loadedTurn({ modelPreset: "claude-sigma", metadata: [PERSISTENT_SESSION] }));
    const config = { ...CONFIG, sessionEnabled: false };
    const summarize = vi.fn().mockResolvedValue(summaryResult("요약", { model: "test" }));
    const foldIfNeeded = vi.fn();
    const { pipeline } = buildPipeline(repository, { config, summarize, storyFolder: { foldIfNeeded } });

    expect(await pipeline.enqueue(COMPLETE_JOB)).toEqual({ status: "stored" });
    expect(summarize).toHaveBeenCalledWith(expect.anything(), config);
    expect(foldIfNeeded).toHaveBeenCalledWith("session-a", expect.objectContaining({ sessionEnabled: true, sessionStages: [{ backend: "claude", model: "model-tango" }] }));
  });

  it("does no provider work for an ordinary session while the feature flag is off", async () => {
    const repository = fakeRepository();
    const extract = vi.fn();
    const { pipeline, summarize } = buildPipeline(repository, {
      config: { ...CONFIG, turnEnabled: false, sessionEnabled: true },
      persistentInstructionExtractor: { extract },
    });

    await expect(pipeline.enqueue(COMPLETE_JOB)).resolves.toEqual({ status: "skipped", reason: "disabled" });

    expect(repository.loadTurn).toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
    expect(extract).not.toHaveBeenCalled();
    expect(repository.appendSummary).not.toHaveBeenCalled();
  });

  it("reports stored and skipped outcomes through the public queue entry", async () => {
    const repository = fakeRepository();
    const { pipeline } = buildPipeline(repository);

    await expect(pipeline.enqueue(COMPLETE_JOB)).resolves.toEqual({ status: "stored" });

    repository.loadTurn.mockResolvedValueOnce(null);
    await expect(pipeline.enqueue({ ...COMPLETE_JOB, completeEventId: 21 })).resolves.toEqual({
      status: "skipped",
      reason: "turn_not_reconstructable",
    });
  });

  it("returns a usage-limit failure so the catch-up round can stop", async () => {
    const failure = new Error("turn summary failed after 1 attempts", {
      cause: Object.assign(
        new Error("codex exec exited 1: You've hit your usage limit."),
        { code: "CODEX_USAGE_LIMIT" },
      ),
    });
    const { pipeline, logger } = buildPipeline(fakeRepository(), {
      summarize: vi.fn().mockRejectedValue(failure),
    });

    await expect(pipeline.enqueue(COMPLETE_JOB)).resolves.toEqual({ status: "failed", error: failure });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure, sessionId: "session-a" }),
      "Turn summary skipped",
    );
  });

  it("publishes DB gap events before the newly appended summary", async () => {
    const repository = fakeRepository();
    const hub = new RuntimeSessionEventHub();
    const seen: Record<string, unknown>[] = [];
    hub.subscribe("session-a", (event) => seen.push(event.data));
    const summarize = vi.fn().mockResolvedValue(summaryResult("요약", {
      latencyMs: 70,
      spawnDurationMs: 60,
      peakConcurrentSpawns: 2,
      usage: { input_tokens: 10 },
    }));
    const appendSessionUpdate = vi.fn();
    const foldIfNeeded = vi.fn().mockResolvedValue(undefined);
    repository.appendSummary.mockResolvedValue({
      inserted: true,
      eventId: 22,
      previewUpdate: {
        status: "running",
        updatedAt: "2026-07-31T00:00:00.000Z",
        lastMessage: {
          type: "turn_summary",
          preview: "요약",
          timestamp: "2026-07-31T00:00:00.000Z",
        },
        lastEventId: 22,
        lastReadEventId: 20,
      },
    });
    const { pipeline, logger } = buildPipeline(repository, {
      config: { ...CONFIG, model: "gpt-model-o" },
      summarize,
      eventHub: hub,
      sessionBroadcaster: { append: appendSessionUpdate },
      storyFolder: { foldIfNeeded },
      nowEpochSeconds: () => 123,
    });

    await completeAndDrain(pipeline);

    expect(repository.appendSummary).toHaveBeenCalledWith(
      "session-a",
      expect.objectContaining({
        type: "turn_summary",
        model: "gpt-model-o",
        turn_start_event_id: 10,
        final_response_event_id: 19,
        parent_event_id: 19,
        timestamp: 123,
      }),
      STORE_KEY,
    );
    expect(summarize).toHaveBeenCalledWith(
      expect.objectContaining({
        speaker: {
          kind: "user",
          displayName: "Jane Doe",
          source: "browser",
          userId: "operator@example.com",
        },
      }),
      expect.objectContaining({ model: "gpt-model-o" }),
    );
    expect(seen).toEqual([
      {
        type: "event",
        agentSessionId: "session-a",
        event: { type: "progress", _event_id: 21, text: "late" },
      },
      {
        type: "event",
        agentSessionId: "session-a",
        event: expect.objectContaining({
          type: "turn_summary",
          _event_id: 22,
          content: "요약",
        }),
      },
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        latencyMs: 70,
        spawnDurationMs: 60,
        peakConcurrentSpawns: 2,
      }),
      "Turn summary stored",
    );
    expect(appendSessionUpdate).not.toHaveBeenCalled();
    expect(foldIfNeeded).toHaveBeenCalledWith("session-a");
  });

  it("skips cache keepalive inputs before summary generation", async () => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(loadedTurn({
      metadata: [PERSISTENT_SESSION],
      userText: "keepalive",
      inputPurpose: "cache_keepalive",
    }));
    const { pipeline, summarize } = buildPipeline(repository);

    await completeAndDrain(pipeline);

    expect(summarize).not.toHaveBeenCalled();
    expect(repository.appendSummary).not.toHaveBeenCalled();
  });

  it("summarizes PAS agent-origin turns without running persistent extraction", async () => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(loadedTurn({
      metadata: [callerInfo("agent"), PERSISTENT_SESSION],
      userText: "위임 보고",
      assistantText: "작업 결과",
      speaker: { kind: "agent", agentName: "라온빈" },
    }));
    const summarize = vi.fn().mockResolvedValue(summaryResult("위임 결과 요약"));
    const extract = vi.fn();
    const instructionCommandSender = vi.fn();
    const { pipeline } = buildPipeline(repository, {
      summarize, persistentInstructionExtractor: { extract }, instructionCommandSender,
    });

    await completeAndDrain(pipeline);

    expect(summarize).toHaveBeenCalledWith(
      expect.objectContaining({ userText: "위임 보고" }),
      CONFIG,
    );
    expect(repository.appendSummary).toHaveBeenCalledWith(
      "session-a",
      expect.objectContaining({ content: "위임 결과 요약" }),
      STORE_KEY,
    );
    expect(extract).not.toHaveBeenCalled();
    expect(instructionCommandSender).not.toHaveBeenCalled();
  });

  it("extracts human PAS instructions using the persisted turn number and H1 command shape", async () => {
    const repository = fakeRepository();
    const userText = "앞으로 설명은 간결하게 써 줘. 앞으로 응답은 한국어로 해 줘.";
    repository.loadTurn.mockResolvedValue(loadedTurn({
      metadata: [
        callerInfo("browser"),
        PERSISTENT_SESSION,
        {
          type: "persistent_instructions",
          value: [activeInstruction("instruction-existing", "앞으로 설명은 간결하게 써 줘.", {
            source_turns: ["T1"],
            source_event_ids: [3],
          })],
        },
      ],
      inputId: "input-10",
      userText,
      assistantText: "알겠습니다.",
      speaker: { kind: "user", displayName: "사용자", source: "browser" },
    }));
    repository.countTurnSummariesThrough.mockResolvedValue(5);
    const summarize = vi.fn().mockResolvedValue(summaryResult("간결한 설명 선호를 확인했다."));
    const extract = vi.fn().mockResolvedValue([
      {
        text: "앞으로 설명은 간결하게 써 줘.",
        existingId: "instruction-existing",
        sourceQuote: "앞으로 설명은 간결하게 써 줘.",
      },
      {
        text: "앞으로 응답은 한국어로 해 줘.",
        sourceQuote: "앞으로 응답은 한국어로 해 줘.",
      },
    ] satisfies readonly PersistentInstructionCandidate[]);
    const instructionCommandSender = vi.fn().mockResolvedValue({
      type: "persistent_session_instructions_applied",
    });
    const { pipeline } = buildPipeline(repository, {
      summarize, persistentInstructionExtractor: { extract }, instructionCommandSender,
    });

    await completeAndDrain(pipeline);

    expect(repository.countTurnSummariesThrough).toHaveBeenCalledWith("session-a", 22);
    expect(repository.appendSummary).toHaveBeenCalledWith(
      "session-a",
      expect.objectContaining({ content: "간결한 설명 선호를 확인했다." }),
      STORE_KEY,
    );
    expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ userText }), CONFIG);
    expect(extract).toHaveBeenCalledWith({
      userText,
      activeInstructions: [{
        id: "instruction-existing",
        text: "앞으로 설명은 간결하게 써 줘.",
      }],
    }, CONFIG);
    const command = instructionCommandSender.mock.calls[0]?.[0];
    expect(parsePersistentInstructionsApplyPayload(command)).toMatchObject({
      ok: true,
      value: {
        session_id: "session-a",
        origin: "extracted",
        anchor: "input-10",
        ops: [
          {
            op: "touch",
            id: "instruction-existing",
            source_turns: ["T5"],
            source_event_ids: [10],
          },
          {
            op: "add",
            text: "앞으로 응답은 한국어로 해 줘.",
            source_turns: ["T5"],
            source_event_ids: [10],
          },
        ],
      },
    });
  });

  it("uses only extractor candidates after ordinary summary and story fold", async () => {
    const repository = fakeRepository();
    const userText = "이 카드도 체크, 큰 문제 없으면 진행.";
    const assistantText = "assistant 발화에서만 온 표현";
    const rawSummary = JSON.stringify({
      summary: "카드 확인을 한 번 요청했다.",
      standing_instructions: [{
        text: "일반 요약에 섞인 후보",
        confidence: 1,
        existing_id: null,
        source_quote: userText,
      }],
    });
    const order: string[] = [];
    repository.loadPreviousSummaries.mockResolvedValue(["이전 요약에서만 온 표현"]);
    repository.loadTurn.mockResolvedValue(loadedTurn({
      metadata: [
        callerInfo("browser"),
        PERSISTENT_SESSION,
        {
          type: "persistent_instructions",
          value: [activeInstruction("instruction-active", "현재 활성 지시에서만 온 표현")],
        },
      ],
      inputId: "input-10",
      userText,
      assistantText,
      speaker: { kind: "user", displayName: "사용자", source: "browser" },
    }));
    repository.countTurnSummariesThrough.mockResolvedValue(5);
    repository.appendSummary.mockImplementation(async () => {
      order.push("append-summary");
      return { inserted: true, eventId: 22 };
    });
    const foldIfNeeded = vi.fn(async () => {
      order.push("fold-story");
    });
    const extract = vi.fn(async () => {
      order.push("extract-instructions");
      return [
        { text: "assistant 후보", sourceQuote: assistantText },
        {
          text: "활성 지시 후보",
          existingId: "instruction-active",
          sourceQuote: "현재 활성 지시에서만 온 표현",
        },
        { text: "현재 원문에서만 온 후보", sourceQuote: "이 카드도 체크" },
      ] satisfies readonly PersistentInstructionCandidate[];
    });
    const instructionCommandSender = vi.fn(async (
      _payload: PersistentInstructionsApplyPayload,
    ) => {
      order.push("store-instructions");
    });
    const summarize = vi.fn().mockImplementation(async () => {
      order.push("summarize");
      return summaryResult(rawSummary);
    });
    const { pipeline } = buildPipeline(repository, {
      summarize,
      persistentInstructionExtractor: { extract },
      storyFolder: { foldIfNeeded },
      instructionCommandSender,
    });

    await completeAndDrain(pipeline);

    expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ userText }), CONFIG);
    expect(repository.appendSummary).toHaveBeenCalledWith(
      "session-a",
      expect.objectContaining({ content: rawSummary }),
      STORE_KEY,
    );
    expect(extract).toHaveBeenCalledWith({
      userText,
      activeInstructions: [{
        id: "instruction-active",
        text: "현재 활성 지시에서만 온 표현",
      }],
    }, CONFIG);
    expect(order).toEqual([
      "summarize",
      "append-summary",
      "fold-story",
      "extract-instructions",
      "store-instructions",
    ]);
    expect(instructionCommandSender).toHaveBeenCalledTimes(1);
    const command = instructionCommandSender.mock.calls[0]?.[0];
    if (command === undefined) {
      throw new Error("Expected the persistent instruction command");
    }
    expect(parsePersistentInstructionsApplyPayload(command)).toMatchObject({
      ok: true,
      value: {
        origin: "extracted",
        ops: [{
          op: "add",
          text: "현재 원문에서만 온 후보",
          source_turns: ["T5"],
          source_event_ids: [10],
        }],
      },
    });
    const firstOperation = command.ops[0];
    if (firstOperation === undefined) {
      throw new Error("Expected one persistent instruction operation");
    }
    expect(firstOperation).not.toHaveProperty("source_quote");
  });

  it.each([
    ["warns and keeps the summary and story when extraction fails", {
      extract: () => vi.fn().mockRejectedValue(new Error("private user text")),
      sender: () => vi.fn(),
      stage: "extractor",
      reason: "failed",
      secret: "private user text",
      senderUntouched: true,
    }],
    ["warns and keeps the summary and story when instruction storage fails", {
      extract: () => vi.fn().mockResolvedValue([{
        text: "간결하게 답해 줘.",
        sourceQuote: "앞으로 간결하게 답해 줘.",
      }]),
      sender: () => vi.fn().mockRejectedValue(new Error("private command payload")),
      stage: "instruction_store",
      reason: "failed",
      secret: "private command payload",
      senderUntouched: false,
    }],
    ["warns when the extractor is not wired without blocking summary and fold", {
      extract: undefined,
      sender: () => vi.fn(),
      stage: "extractor",
      reason: "dependency_unavailable",
      secret: null,
      senderUntouched: true,
    }],
  ])("%s", async (_name, { extract, sender, stage, reason, secret, senderUntouched }) => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(preferenceTurn());
    repository.countTurnSummariesThrough.mockResolvedValue(5);
    const foldIfNeeded = vi.fn();
    const instructionCommandSender = sender();
    const { pipeline, logger } = buildPipeline(repository, {
      summarize: vi.fn().mockResolvedValue(summaryResult("일반 요약은 저장되어야 한다.")),
      ...(extract === undefined ? {} : { persistentInstructionExtractor: { extract: extract() } }),
      storyFolder: { foldIfNeeded },
      instructionCommandSender,
    });

    await completeAndDrain(pipeline);

    expect(repository.appendSummary).toHaveBeenCalledWith(
      "session-a",
      expect.objectContaining({ content: "일반 요약은 저장되어야 한다." }),
      STORE_KEY,
    );
    expect(foldIfNeeded).toHaveBeenCalledWith("session-a");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-a", stage, reason }),
      "Persistent instruction extraction skipped",
    );
    if (secret !== null) expect(logger.warn.mock.calls.flat().join(" ")).not.toContain(secret);
    if (senderUntouched) expect(instructionCommandSender).not.toHaveBeenCalled();
  });

  it("omits the H1 anchor when the input event has no input_id", async () => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(preferenceTurn({
      metadata: [callerInfo("soul-app"), PERSISTENT_SESSION],
      speaker: { kind: "user", displayName: "사용자", source: "soul-app" },
    }));
    repository.countTurnSummariesThrough.mockResolvedValue(5);
    const instructionCommandSender = vi.fn();
    const { pipeline } = buildPipeline(repository, {
      summarize: vi.fn().mockResolvedValue(summaryResult("선호를 기록했다.")),
      persistentInstructionExtractor: {
        extract: vi.fn().mockResolvedValue([{
          text: "간결하게 답해 줘.",
          sourceQuote: "앞으로 간결하게 답해 줘.",
        }]),
      },
      instructionCommandSender,
    });

    await completeAndDrain(pipeline);

    expect(instructionCommandSender).toHaveBeenCalledWith(
      expect.not.objectContaining({ anchor: expect.anything() }),
    );
  });

  it("reduces the measured 15-turn fixture to nine complete store-and-fold paths", async () => {
    const repository = fakeRepository();
    const fixture = measuredFifteenTurnFixture();
    repository.loadTurn.mockImplementation(async (_sessionId, completeEventId) => {
      const turn = fixture.find((candidate) =>
        candidate.completeEventId === completeEventId
      );
      if (turn === undefined) return null;
      return loadedTurn({
        sessionId: "parent-session",
        turnStartEventId: turn.turn,
        finalResponseEventId: turn.completeEventId - 1,
        userText: `turn-${turn.turn}`,
        assistantText: `response-${turn.turn}`,
        startEvidence: turn.startEvidence,
      });
    });
    let persistedTurn = 0;
    const appendedTurns: number[] = [];
    repository.appendSummary.mockImplementation(async (_sessionId, payload) => {
      persistedTurn = Number(payload.turn_start_event_id);
      appendedTurns.push(persistedTurn);
      return { inserted: true, eventId: 10_000 + persistedTurn };
    });
    repository.loadGapEvents.mockResolvedValue([]);
    const foldedTurns: number[] = [];
    const foldIfNeeded = vi.fn().mockImplementation(async () => {
      foldedTurns.push(persistedTurn);
    });
    const summarize = vi.fn().mockImplementation(async ({ userText }) =>
      summaryResult(`summary-${userText}`, { model: "gpt-model-r" })
    );
    const { pipeline } = buildPipeline(repository, { summarize, storyFolder: { foldIfNeeded } });

    pipeline.accept(fixture.map((turn) =>
      nodeEvent("node-a", "parent-session", {
        type: "complete",
        _event_id: turn.completeEventId,
      })
    ));
    await pipeline.drain();

    const included = [1, 2, 3, 4, 6, 7, 8, 10, 13];
    const excluded = [5, 9, 11, 12, 14, 15];
    expect(summarize.mock.calls.map((call) => call[0].userText)).toEqual(
      included.map((turn) => `turn-${turn}`),
    );
    expect(appendedTurns).toEqual(included);
    expect(foldedTurns).toEqual(included);
    expect(summarize).toHaveBeenCalledTimes(9);
    expect(repository.appendSummary).toHaveBeenCalledTimes(9);
    expect(foldIfNeeded).toHaveBeenCalledTimes(9);
    for (const turn of excluded) {
      expect(summarize.mock.calls).not.toContainEqual([
        expect.objectContaining({ userText: `turn-${turn}` }),
        expect.anything(),
      ]);
      expect(appendedTurns).not.toContain(turn);
      expect(foldedTurns).not.toContain(turn);
    }
  });

  it.each([
    [
      completionEvidence({ currentRevision: 1_207, currentTerminalStatus: "error" }),
      "delegated_terminal_failure",
    ],
    [
      completionEvidence({
        currentRevision: 200,
        previousCompletedRevision: 169,
        hasNewExternalInput: false,
      }),
      "delegated_completion_without_new_input",
    ],
  ])("logs complete structural evidence for %s", async (startEvidence, reason) => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(loadedTurn({
      sessionId: "parent-session",
      userText: "위임 결과",
      assistantText: "처리 결과",
      startEvidence,
    }));
    const { pipeline, summarize, logger } = buildPipeline(repository);

    await completeAndDrain(pipeline, "parent-session");

    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        childSessionId: "child-a",
        currentRevision: startEvidence.currentRevision,
        previousCompletedRevision: startEvidence.previousCompletedRevision,
        evidenceState: "complete",
        reason,
      }),
      "Turn summary skipped",
    );
    expect(summarize).not.toHaveBeenCalled();
    expect(repository.appendSummary).not.toHaveBeenCalled();
  });

  it("logs null relation fields for a non-completion system notification", async () => {
    const repository = fakeRepository();
    repository.loadTurn.mockResolvedValue(loadedTurn({
      sessionId: "parent-session",
      userText: "정리 후속",
      assistantText: "이미 완료됐다.",
      startEvidence: { kind: "system_notification", evidenceState: "complete" },
    }));
    const { pipeline, logger } = buildPipeline(repository);

    await completeAndDrain(pipeline, "parent-session");

    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        childSessionId: null,
        currentRevision: null,
        previousCompletedRevision: null,
        evidenceState: "complete",
        reason: "system_notification",
      }),
      "Turn summary skipped",
    );
  });

  it("prechecks dedupe before invoking the provider", async () => {
    const repository = fakeRepository();
    repository.hasSummary.mockResolvedValue(true);
    const { pipeline, summarize, logger } = buildPipeline(repository);

    await completeAndDrain(pipeline);

    expect(summarize).not.toHaveBeenCalled();
    expect(repository.appendSummary).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "already_summarized",
        sessionId: "session-a",
        completeEventId: 20,
      }),
      "Turn summary skipped",
    );
  });

  it.each([
    ["turn_not_reconstructable", (repository: ReturnType<typeof fakeRepository>) => {
      repository.loadTurn.mockResolvedValue(null);
    }],
    ["excluded_folder", (repository: ReturnType<typeof fakeRepository>) => {
      repository.loadTurn.mockResolvedValue(loadedTurn({ folderId: CONFIG.excludedFolderIds[0] ?? null }));
    }],
    ["session_not_summarizable", (repository: ReturnType<typeof fakeRepository>) => {
      repository.isSessionSummarizable.mockResolvedValue(false);
    }],
  ])("debug-logs the %s skip reason", async (reason, arrange) => {
    const repository = fakeRepository();
    arrange(repository);
    const { pipeline, summarize, logger } = buildPipeline(repository);

    await completeAndDrain(pipeline);

    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        reason,
        sessionId: "session-a",
        completeEventId: 20,
      }),
      "Turn summary skipped",
    );
    expect(summarize).not.toHaveBeenCalled();
  });

  it("logs one skip and leaves persistence untouched when the provider fails", async () => {
    const repository = fakeRepository();
    const { pipeline, logger } = buildPipeline(repository, {
      summarize: vi.fn().mockRejectedValue(new Error("provider timeout")),
    });

    await completeAndDrain(pipeline);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-a",
        completeEventId: 20,
      }),
      "Turn summary skipped",
    );
    expect(repository.appendSummary).not.toHaveBeenCalled();
  });

  it("skips an interrupted session even if interruption settles during the model call", async () => {
    const repository = fakeRepository();
    repository.isSessionSummarizable
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const { pipeline, summarize, logger } = buildPipeline(repository, {
      summarize: vi.fn().mockResolvedValue(summaryResult("폐기할 요약", { model: "gpt-model-r", latencyMs: 10 })),
    });

    await completeAndDrain(pipeline);

    expect(summarize).toHaveBeenCalledTimes(1);
    expect(repository.appendSummary).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "session_not_summarizable",
        phase: "after_summarization",
      }),
      "Turn summary skipped",
    );
  });

  it("serializes one session while allowing different sessions to overlap", async () => {
    const blockers: Array<() => void> = [];
    const summarize = vi.fn().mockImplementation(() =>
      new Promise((resolve) => blockers.push(() => resolve(summaryResult("요약", { model: "gpt-model-r" }))))
    );
    const { pipeline } = buildPipeline(fakeRepository(), { summarize });

    pipeline.accept([
      nodeEvent("node-a", "session-a", { type: "complete", _event_id: 20 }),
      nodeEvent("node-a", "session-a", { type: "complete", _event_id: 30 }),
      nodeEvent("node-b", "session-b", { type: "complete", _event_id: 20 }),
    ]);
    await vi.waitFor(() => expect(summarize).toHaveBeenCalledTimes(2));
    blockers.splice(0).forEach((release) => release());
    await vi.waitFor(() => expect(summarize).toHaveBeenCalledTimes(3));
    blockers.splice(0).forEach((release) => release());
    await pipeline.drain();
  });
});

const COMPLETE_JOB = { nodeId: "node-a", sessionId: "session-a", completeEventId: 20 };
const STORE_KEY = "turn_summary:10:19";
const PERSISTENT_SESSION = { type: "persistent_session", value: { enabled: true } };
const callerInfo = (source: string) => ({ type: "caller_info", value: { source } });

function summaryResult(content: string, extra: Record<string, unknown> = {}) {
  return { content, model: "gpt-model-o", latencyMs: 1, attempts: 1, ...extra };
}

function loadedTurn(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: "session-a",
    folderId: "allowed-folder",
    metadata: [callerInfo("browser")],
    turnStartEventId: 10,
    finalResponseEventId: 19,
    userText: "요청",
    assistantText: "응답",
    startEvidence: { kind: "user_message", evidenceState: "complete" },
    ...overrides,
  };
}

function preferenceTurn(overrides: Record<string, unknown> = {}) {
  return loadedTurn({
    metadata: [callerInfo("browser"), PERSISTENT_SESSION],
    userText: "앞으로 간결하게 답해 줘.",
    assistantText: "알겠습니다.",
    speaker: { kind: "user", displayName: "사용자", source: "browser" },
    ...overrides,
  });
}

function activeInstruction(id: string, text: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    text,
    source_turns: [],
    source_event_ids: [],
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    status: "active",
    origin: "user",
    ...overrides,
  };
}

type PipelineDeps = ConstructorParameters<typeof TurnSummaryPipeline>[0];

function buildPipeline(
  repository: ReturnType<typeof fakeRepository>,
  options: Partial<PipelineDeps> & { config?: TurnSummaryConfig; summarize?: ReturnType<typeof vi.fn> } = {},
) {
  const { config = CONFIG, summarize = vi.fn().mockResolvedValue(summaryResult("요약")), ...overrides } = options;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const pipeline = new TurnSummaryPipeline({
    modelCatalog,
    repository,
    configService: { read: () => config },
    summarizer: { summarize },
    eventHub: new RuntimeSessionEventHub(),
    logger,
    ...overrides,
  });
  return { pipeline, summarize, logger };
}

async function completeAndDrain(pipeline: TurnSummaryPipeline, sessionId = "session-a") {
  pipeline.accept([nodeEvent("node-a", sessionId, { type: "complete", _event_id: 20 })]);
  await pipeline.drain();
}

function nodeEvent(
  nodeId: string,
  sessionId: string,
  eventPayload: Record<string, unknown>,
): NodeRegistryEvent {
  return {
    type: "node_session_event",
    nodeId,
    data: {
      type: "event",
      agentSessionId: sessionId,
      event: eventPayload,
    },
  };
}

function fakeRepository() {
  return {
    loadTurn: vi.fn().mockImplementation(
      async (sessionId: string, completeEventId: number) => ({
        sessionId,
        folderId: "allowed-folder",
        metadata: [{ type: "caller_info", value: { source: "browser" } }],
        turnStartEventId: completeEventId - 10,
        finalResponseEventId: completeEventId - 1,
        userText: "요청",
        assistantText: "응답",
        startEvidence: { kind: "user_message", evidenceState: "complete" },
        speaker: {
          kind: "user",
          displayName: "Jane Doe",
          source: "browser",
          userId: "operator@example.com",
        },
      }),
    ),
    hasSummary: vi.fn().mockResolvedValue(false),
    loadPreviousSummaries: vi.fn().mockResolvedValue(["직전 요약"]),
    countTurnSummariesThrough: vi.fn().mockResolvedValue(1),
    isSessionSummarizable: vi.fn().mockResolvedValue(true),
    appendSummary: vi.fn().mockResolvedValue({ inserted: true, eventId: 22 }),
    loadGapEvents: vi.fn().mockResolvedValue([{
      type: "event",
      agentSessionId: "session-a",
      event: { type: "progress", _event_id: 21, text: "late" },
    }]),
  } satisfies Record<keyof TurnSummaryRepositoryPort, ReturnType<typeof vi.fn>>;
}

function completionEvidence(overrides: Record<string, unknown> = {}) {
  return {
    kind: "completion_notification" as const,
    evidenceState: "complete" as const,
    childSessionId: "child-a",
    currentRevision: 1_038,
    previousCompletedRevision: 381,
    currentTerminalStatus: "completed",
    hasNewExternalInput: true,
    ...overrides,
  };
}

function measuredFifteenTurnFixture() {
  return [
    { turn: 1, completeEventId: 100, startEvidence: { kind: "user_message" as const, evidenceState: "complete" as const } },
    { turn: 2, completeEventId: 200, startEvidence: completionEvidence({ currentRevision: 381, previousCompletedRevision: null }) },
    { turn: 3, completeEventId: 300, startEvidence: completionEvidence({ currentRevision: 1_038, previousCompletedRevision: 381 }) },
    { turn: 4, completeEventId: 400, startEvidence: completionEvidence({ currentRevision: 1_203, previousCompletedRevision: 1_038 }) },
    { turn: 5, completeEventId: 500, startEvidence: completionEvidence({ currentRevision: 1_207, previousCompletedRevision: 1_203, currentTerminalStatus: "error", hasNewExternalInput: false }) },
    { turn: 6, completeEventId: 600, startEvidence: completionEvidence({ currentRevision: 1_726, previousCompletedRevision: 1_203 }) },
    { turn: 7, completeEventId: 700, startEvidence: completionEvidence({ currentRevision: 1_811, previousCompletedRevision: 1_726 }) },
    { turn: 8, completeEventId: 800, startEvidence: completionEvidence({ currentRevision: 2_326, previousCompletedRevision: 1_811 }) },
    { turn: 9, completeEventId: 900, startEvidence: completionEvidence({ currentRevision: 2_330, previousCompletedRevision: 2_326, currentTerminalStatus: "error", hasNewExternalInput: false }) },
    { turn: 10, completeEventId: 1_000, startEvidence: completionEvidence({ currentRevision: 2_466, previousCompletedRevision: 2_326 }) },
    { turn: 11, completeEventId: 1_100, startEvidence: completionEvidence({ currentRevision: 2_470, previousCompletedRevision: 2_466, currentTerminalStatus: "error", hasNewExternalInput: false }) },
    { turn: 12, completeEventId: 1_200, startEvidence: completionEvidence({ currentRevision: 2_474, previousCompletedRevision: 2_466, currentTerminalStatus: "error", hasNewExternalInput: false }) },
    { turn: 13, completeEventId: 1_300, startEvidence: completionEvidence({ childSessionId: "child-b", currentRevision: 169, previousCompletedRevision: null }) },
    { turn: 14, completeEventId: 1_400, startEvidence: completionEvidence({ childSessionId: "child-b", currentRevision: 187, previousCompletedRevision: 169, hasNewExternalInput: false }) },
    { turn: 15, completeEventId: 1_500, startEvidence: completionEvidence({ childSessionId: "child-b", currentRevision: 200, previousCompletedRevision: 169, hasNewExternalInput: false }) },
  ];
}
