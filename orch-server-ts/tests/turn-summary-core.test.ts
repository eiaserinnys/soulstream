import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import {
  buildCodexExecInvocation,
  CodexExecTurnSummarizer,
  parseCodexJsonl,
} from "../src/turn-summary/codex_exec_turn_summarizer.js";
import { resolveCodexCliPath } from "@soulstream/executable-path";
import { ModelChainTurnSummarizer } from
  "../src/turn-summary/turn_summary_model_chain.js";
import { AntigravityEphemeralExecutor } from "../src/llm/antigravity_ephemeral_executor.js";
import { isTurnSummaryUsageLimitError } from "../src/turn-summary/error_chain.js";
import {
  OpenAiApiTurnSummarizer,
} from "../src/turn-summary/openai_api_turn_summarizer.js";
import {
  TurnSummaryProviderRouter,
  TurnSummaryProviderUnavailableError,
} from "../src/turn-summary/turn_summary_provider_router.js";
import {
  buildTurnSummaryPrompt,
  truncateCodepoints,
} from "../src/turn-summary/turn_summarizer.js";
import type { TurnSummarySpeaker } from
  "../src/turn-summary/turn_summary_speaker.js";
import {
  readSummarySettingsSeed,
  TurnSummaryConfigService,
  type TurnSummaryConfig,
} from "../src/turn-summary/turn_summary_config.js";
import {
  findBlockedChildProcessEnvKeys,
  sanitizeChildProcessEnv,
} from "../src/runtime/child_process_env.js";

import { addVirtualFile, resetVirtualFs } from "./helpers/virtual_fs.js";
import type { ModelCatalogSource } from "../src/model/model_catalog_source.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { OPERATING_SUMMARY_SETTINGS, summarySettingsReader } from "./helpers/summary_settings.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const { virtualFs } = await import("./helpers/virtual_fs.js");
  return virtualFs(actual);
});

afterEach(() => {
  resetVirtualFs();
});

// mkdtempSync 결과를 회수하지 않으면 실행마다 /tmp에 디렉토리가 쌓인다.
const trackedTempDirs: string[] = [];

function trackTempDir(prefix: string): string {
  const directory = mkdtempSync(prefix);
  trackedTempDirs.push(directory);
  return directory;
}

afterAll(() => {
  for (const directory of trackedTempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});


const CONFIG: TurnSummaryConfig = {
  turnEnabled: true,
  sessionEnabled: true,
  instruction:
    "①사용자가 요청한 것 ②에이전트가 한 일 ③결과를 한국어 1~3줄로 요약하라. 원문에 없는 사실을 만들지 말 것.",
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

const tempDirs: string[] = [];

const SPEAKER_LABEL_CASES = [
  [
    {
      kind: "user",
      displayName: "Jane Doe",
      source: "browser",
      userId: "operator@example.com",
    },
    "[발화자: Jane Doe (사용자, browser, user_id: operator@example.com)]",
  ],
  [
    {
      kind: "agent",
      agentName: "라온빈",
    },
    "[발화자: 라온빈 (위임 에이전트 보고)]",
  ],
  [
    {
      kind: "delegated_session",
      childSessionId: "6c958db1-f792-445e-b355-6c5537b0c5c1",
      agentName: "라온빈",
    },
    "[발화자: 라온빈 (위임 세션 완료 보고, session_id: 6c958db1-f792-445e-b355-6c5537b0c5c1)]",
  ],
  [
    {
      kind: "system",
    },
    "[발화자: 시스템]",
  ],
] satisfies readonly (readonly [TurnSummarySpeaker, string])[];

afterEach(() => {
  vi.restoreAllMocks();
  for (const path of tempDirs.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

describe("turn summary prompt", () => {
  it("truncates on Unicode codepoint boundaries", () => {
    expect(truncateCodepoints("가😀나다", 3)).toBe("가😀나");
  });

  it("uses the configured instruction and the latest rolling summaries", () => {
    const prompt = buildTurnSummaryPrompt({
      userText: "요청",
      assistantText: "결과",
      previousSummaries: ["1", "2", "3", "4", "5", "6"],
    }, CONFIG);

    expect(prompt).toContain(CONFIG.instruction);
    expect(prompt).not.toContain("\n1. 1\n");
    expect(prompt).toContain("\n1. 2\n");
    expect(prompt).toContain("\n5. 6\n");
    expect(prompt).toContain("[사용자 메시지]\n요청");
    expect(prompt).toContain("[에이전트 최종 응답]\n결과");
  });

  it("keeps the ordinary summary prompt separate from persistent extraction", () => {
    const prompt = buildTurnSummaryPrompt({
      userText: "앞으로 간결하게 답해 줘.",
      assistantText: "알겠습니다.",
      previousSummaries: [],
    }, CONFIG);

    expect(prompt).toContain(CONFIG.instruction);
    expect(prompt).toContain("[사용자 메시지]\n앞으로 간결하게 답해 줘.");
    expect(prompt).toContain("[에이전트 최종 응답]\n알겠습니다.");
    expect(prompt).not.toContain("standing_instructions");
    expect(prompt).not.toContain("[현재 활성 지속 지시 목록]");
  });

  it("forwards optional summarizer output options through the provider router", async () => {
    const result = {
      content: "요약",
      model: "gpt-model-o",
      latencyMs: 1,
      attempts: 1,
    };
    const codex = { summarize: vi.fn().mockResolvedValue(result) };
    const router = new TurnSummaryProviderRouter({ codex });
    const input = {
      userText: "요청",
      assistantText: "응답",
      previousSummaries: [],
    };
    const options = { outputSchema: { type: "object" } };

    await router.summarize(input, CONFIG, options);

    expect(codex.summarize).toHaveBeenCalledWith(input, CONFIG, options);
  });

  it("leaves optional output options out of the OpenAI provider path", async () => {
    const result = {
      content: "평문 요약",
      model: "gpt-5.4-mini-test",
      latencyMs: 1,
      attempts: 1,
    };
    const openaiApi = { summarize: vi.fn().mockResolvedValue(result) };
    const router = new TurnSummaryProviderRouter({
      codex: { summarize: vi.fn() },
      openaiApi,
    });
    const input = {
      userText: "요청",
      assistantText: "응답",
      previousSummaries: [],
    };
    const config = { ...CONFIG, provider: "openai-api" as const };
    const options = { outputSchema: { type: "object" } };

    await router.summarize(input, config, options);

    expect(openaiApi.summarize).toHaveBeenCalledWith(input, config);
  });

  it.each(SPEAKER_LABEL_CASES)(
    "labels %o turn-start speakers",
    (speaker, expectedLabel) => {
      const input = {
        userText: "요청",
        assistantText: "결과",
        previousSummaries: [],
        speaker,
      };

      const prompt = buildTurnSummaryPrompt(input, CONFIG);

      expect(prompt).toContain(
        `[턴 시작 발화]\n${expectedLabel}\n요청`,
      );
      expect(prompt).not.toContain("[사용자 메시지]\n요청");
    },
  );

  it("preserves the legacy prompt when speaker metadata is missing", () => {
    const prompt = buildTurnSummaryPrompt({
      userText: "레거시 요청",
      assistantText: "결과",
      previousSummaries: [],
    }, CONFIG);

    expect(prompt).toContain("[사용자 메시지]\n레거시 요청");
    expect(prompt).not.toContain("[발화자:");
  });
});

describe("TurnSummaryConfigService", () => {
  it("loads a legacy openai-api overlay", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-api-legacy-"));
    const path = join(dir, "turn-summary.yaml");
    const source = readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8");
    writeFileSync(path, source, "utf8");
    writeFileSync(join(dir, "turn-summary.local.yaml"), "provider: openai-api\nmodel: summary-model\n", "utf8");
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), summarySettingsReader());

    expect(service.read()).toMatchObject({ provider: "openai-api", model: "summary-model" });
  });

  it("still accepts the story and extraction model keys of an openai-api overlay", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-api-overlay-"));
    const path = join(dir, "turn-summary.yaml");
    const source = readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8");
    writeFileSync(path, source, "utf8");
    writeFileSync(join(dir, "turn-summary.local.yaml"),
      "provider: openai-api\nmodel: one\nstory_model: two\ninstruction_extraction_model: three\n", "utf8");
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), summarySettingsReader());
    expect(service.read()).toMatchObject({ provider: "openai-api", model: "one" });
  });
  it("resolves the catalog task default and lets the local model override win", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-catalog-"));
    const path = join(dir, "turn-summary.yaml");
    const source = readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8")
      .replace(/^model:.*\n|^story_model:.*\n|^instruction_extraction_model:.*\n/gm, "");
    writeFileSync(path, source, "utf8");
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), summarySettingsReader());
    expect(service.read()).toMatchObject({ model: "gpt-model-r" });
    writeFileSync(join(dir, "turn-summary.local.yaml"), "model: one\nstory_model: two\ninstruction_extraction_model: three\n", "utf8");
    expect(service.read()).toMatchObject({ model: "one" });
  });

  it("resolves the stored model order of each purpose into stages", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-stages-"));
    const path = join(dir, "turn-summary.yaml");
    writeFileSync(path, readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8"), "utf8");
    const settings = summarySettingsReader(OPERATING_SUMMARY_SETTINGS);
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), settings);
    expect(service.read()).toMatchObject({
      turnEnabled: true,
      sessionEnabled: true,
      turnStages: [
        { backend: "claude", model: "model-tango" },
        { backend: "antigravity", model: "gemini-4-november" },
        { backend: "codex", model: "gpt-model-o" },
      ],
      sessionStages: [
        { backend: "claude", model: "model-tango" },
        { backend: "codex", model: "gpt-model-r" },
      ],
    });
    settings.set({
      turn: { enabled: false, model_presets: [] },
      session: { enabled: true, model_presets: ["codex-5.6-romeo"] },
    });
    expect(service.read()).toMatchObject({
      turnEnabled: false,
      sessionEnabled: true,
      turnStages: [],
      sessionStages: [{ backend: "codex", model: "gpt-model-r" }],
    });
  });

  it("ignores the file's enabled and preferred presets once settings are the source", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-file-keys-"));
    const path = join(dir, "turn-summary.yaml");
    writeFileSync(path, readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8"), "utf8");
    writeFileSync(join(dir, "turn-summary.local.yaml"), "enabled: true\npreferred_model_presets: [gemini-4-november]\n", "utf8");
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), summarySettingsReader());
    expect(service.read()).toMatchObject({ turnEnabled: false, sessionEnabled: false, turnStages: [], sessionStages: [] });
  });

  it("skips a stored preset the catalogue cannot serve and warns once", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-stale-preset-"));
    const path = join(dir, "turn-summary.yaml");
    writeFileSync(path, readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8"), "utf8");
    const warn = vi.fn();
    const settings = summarySettingsReader({
      turn: { enabled: true, model_presets: ["removed-preset", "kimi-victor", "codex-5.6-oscar"] },
      session: { enabled: false, model_presets: [] },
    });
    const service = new TurnSummaryConfigService(path, { warn }, sampleModelCatalogStore(), settings);
    expect(service.read().turnStages).toEqual([{ backend: "codex", model: "gpt-model-o" }]);
    service.read();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  describe("first-run seed", () => {
    function seedFor(local: string | undefined, catalog: ModelCatalogSource = sampleModelCatalogStore()) {
      const dir = trackTempDir(join(tmpdir(), "turn-summary-seed-"));
      const path = join(dir, "turn-summary.yaml");
      writeFileSync(path, readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8"), "utf8");
      if (local !== undefined) writeFileSync(join(dir, "turn-summary.local.yaml"), local, "utf8");
      return readSummarySettingsSeed(path, catalog);
    }

    it("lays out the order the previous chain ran for an enabled production overlay", () => {
      expect(seedFor("enabled: true\nmodel: gpt-model-o\n")).toEqual(OPERATING_SUMMARY_SETTINGS);
    });

    it("seeds nothing while the file leaves summaries off", () => {
      expect(seedFor(undefined)).toBeUndefined();
      expect(seedFor("enabled: false\n")).toBeUndefined();
    });

    it("lets the overlay's preferred presets and story model decide, and the session order drops antigravity", () => {
      expect(seedFor("enabled: true\npreferred_model_presets: [gemini-4-november]\nstory_model: gpt-model-o\n")).toEqual({
        turn: { enabled: true, model_presets: ["gemini-4-november", "codex-5.6-romeo"] },
        session: { enabled: true, model_presets: ["codex-5.6-oscar"] },
      });
      expect(seedFor("enabled: true\npreferred_model_presets: []\n")).toEqual({
        turn: { enabled: true, model_presets: ["codex-5.6-romeo"] },
        session: { enabled: true, model_presets: ["codex-5.6-romeo"] },
      });
    });

    it("falls back to the task default preset when no codex preset serves the file's model", () => {
      expect(seedFor("enabled: true\nmodel: unlisted-model\nstory_model: other-unlisted\n")).toMatchObject({
        turn: { model_presets: ["claude-tango", "gemini-4-november", "codex-5.6-romeo"] },
        session: { model_presets: ["claude-tango", "codex-5.6-romeo"] },
      });
    });

    it("has no preferred stages when the catalog declares no preferred default", () => {
      const catalog = sampleModelCatalogStore().snapshot();
      const { turn_summary_preferred: _omitted, ...taskDefaults } = catalog.task_defaults;
      expect(seedFor("enabled: true\n", { snapshot: () => ({ ...catalog, task_defaults: taskDefaults }) })).toEqual({
        turn: { enabled: true, model_presets: ["codex-5.6-romeo"] },
        session: { enabled: true, model_presets: ["codex-5.6-romeo"] },
      });
    });
  });

  it("resolves changed task defaults from the supplied catalog", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-changed-catalog-"));
    const path = join(dir, "turn-summary.yaml");
    const source = readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8");
    writeFileSync(path, source, "utf8");
    const catalog = sampleModelCatalogStore().snapshot();
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, {
      snapshot: () => ({ ...catalog, task_defaults: {
        turn_summary: { model_preset: "codex-6.2-quebec" },
        turn_story: { model_preset: "codex-6.1-romeo" },
        instruction_extraction: { model_preset: "codex-5.6-oscar" },
      } }),
    }, summarySettingsReader());
    expect(service.read()).toMatchObject({ model: "gpt-model-q2" });
  });

  it("rejects a task preset whose backend differs from the configured provider", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-provider-"));
    const path = join(dir, "turn-summary.yaml");
    const source = readFileSync(fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url)), "utf8")
      .replace(/^model:.*\n|^story_model:.*\n|^instruction_extraction_model:.*\n/gm, "")
      .replace("provider: codex", "provider: openai-api");
    writeFileSync(path, source, "utf8");
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), summarySettingsReader());
    expect(() => service.read()).toThrow(/backend.*provider/i);
  });
  it("uses the disabled repository default when no local overlay exists", () => {
    const path = fileURLToPath(
      new URL("../config/turn-summary.yaml", import.meta.url),
    );
    const service = new TurnSummaryConfigService(path, {
      warn: vi.fn(),
    }, sampleModelCatalogStore(), summarySettingsReader());

    expect(service.read()).toMatchObject({
      turnEnabled: false,
      sessionEnabled: false,
      provider: "codex",
      model: "gpt-model-r",
      instructionExtractionReasoningEffort: "high",
      codexConcurrencyLimit: 2,
      storyFoldThreshold: 10,
      storyFoldBatchSize: 5,
      storyFoldMaxBatchesPerRun: 4,
      storyCompletedFoldMaxSummaries: 40,
      storyCompletionGraceMs: 1_800_000,
      storyCompletionMinSummaries: 5,
      storyCompletionSweepIntervalMs: 60_000,
      storyNarrativeMaxChars: 1_500,
      storyTimeoutMs: 90_000,
      fallbackTimeoutMs: 90_000,
      storyFoldFailureCooldownMs: 900_000,
      catchUpIntervalMs: 900_000,
      catchUpWindowHours: 72,
      catchUpMaxJobsPerRound: 100,
    });
    const turnInstruction = service.read().instruction;
    expect(turnInstruction).toContain("발화자 라벨에 따라 주어를 정확히 구분");
    expect(turnInstruction).toContain(
      "위임 에이전트 보고나 시스템 알림을 사용자의 요청·발언으로 서술하지 말라",
    );
    expect(turnInstruction).toContain(
      "\"에이전트\"는 [에이전트 최종 응답]을 작성한 이 세션의 어시스턴트 자신",
    );
    expect(turnInstruction).toContain(
      "위임 세션 완료 보고는 해당 위임 세션이 보고한 내용",
    );
    expect(turnInstruction).toContain(
      "사용자와 이 세션의 에이전트와 위임 세션을 서로 뒤바꾸지 말라",
    );
    expect(turnInstruction).toContain(
      "첫 문장은 무엇이 달라졌는지 결과부터",
    );
    expect(turnInstruction).toContain(
      "완료·진행 중·착수·상태 불명 중 하나",
    );
    expect(turnInstruction).toContain(
      "판단 근거가 없으면 반드시 상태 불명",
    );
    expect(turnInstruction).toContain(
      "PR 번호·P0/P1·내부 계약",
    );
    const storyInstruction = service.read().storyInstruction;
    expect(storyInstruction).toContain("[T12]");
    expect(storyInstruction).toContain("[T12-T15]");
    expect(storyInstruction).toContain(
      "모델 선정·정책·보안 관련 결정은 연령과 무관하게 보존",
    );
    expect(storyInstruction).toContain(
      "결정이 번복된 경우 번복 이력을 시간 순서대로 남긴다",
    );
    expect(storyInstruction).toContain(
      "narrative와 highlight의 서두에는 무엇이 달라졌는지 결과와 현재 상태를 먼저",
    );
    expect(storyInstruction).toContain(
      "절차와 경과는 그 뒤에",
    );
    expect(storyInstruction).toContain(
      "PR 번호·P0/P1·내부 계약",
    );
  });

  it("shallow merges a partial local overlay over the repository config", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-config-"));
    tempDirs.push(dir);
    const path = join(dir, "turn-summary.yaml");
    const service = new TurnSummaryConfigService(path, {
      warn: vi.fn(),
    }, sampleModelCatalogStore(), summarySettingsReader());

    writeFileSync(path, yamlConfig("gpt-model-r", false), "utf8");
    writeFileSync(
      join(dir, "turn-summary.local.yaml"),
      "enabled: true\nmodel: gpt-5.4-mini\nstory_fold_threshold: 12\nstory_timeout_ms: 45000\nfallback_timeout_ms: 60000\nstory_fold_failure_cooldown_ms: 60000\n",
      "utf8",
    );

    expect(service.read()).toMatchObject({
      provider: "codex",
      model: "gpt-5.4-mini",
      codexConcurrencyLimit: 2,
      storyFoldThreshold: 12,
      storyTimeoutMs: 45_000,
      fallbackTimeoutMs: 60_000,
      storyFoldFailureCooldownMs: 60_000,
    });
  });

  it("accepts a local story model override without changing the turn summary model", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-config-"));
    tempDirs.push(dir);
    const path = join(dir, "turn-summary.yaml");
    const service = new TurnSummaryConfigService(path, {
      warn: vi.fn(),
    }, sampleModelCatalogStore(), summarySettingsReader());

    writeFileSync(path, yamlConfig("gpt-model-o", false), "utf8");
    writeFileSync(
      join(dir, "turn-summary.local.yaml"),
      "story_model: gpt-model-r\n",
      "utf8",
    );

    expect(service.read()).toMatchObject({
      model: "gpt-model-o",
    });
  });

  it("keeps the last good merged config after an invalid local overlay", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-config-"));
    tempDirs.push(dir);
    const path = join(dir, "turn-summary.yaml");
    const localPath = join(dir, "turn-summary.local.yaml");
    const warnings: unknown[] = [];
    const service = new TurnSummaryConfigService(path, {
      warn: (...args) => warnings.push(args),
    }, sampleModelCatalogStore(), summarySettingsReader());

    writeFileSync(path, yamlConfig("gpt-model-r", false), "utf8");
    writeFileSync(localPath, "model: gpt-5.4-mini\n", "utf8");
    expect(service.read().model).toBe("gpt-5.4-mini");

    writeFileSync(localPath, "unexpected_key: true\n", "utf8");
    expect(service.read().model).toBe("gpt-5.4-mini");
    expect(warnings).toHaveLength(1);
  });

  it("hot reloads valid config and keeps the last good value after an invalid update", () => {
    const dir = trackTempDir(join(tmpdir(), "turn-summary-config-"));
    tempDirs.push(dir);
    const path = join(dir, "turn-summary.yaml");
    const warnings: unknown[] = [];
    const service = new TurnSummaryConfigService(path, {
      warn: (...args) => warnings.push(args),
    }, sampleModelCatalogStore(), summarySettingsReader());

    writeFileSync(path, yamlConfig("gpt-model-r", false), "utf8");
    expect(service.read().model).toBe("gpt-model-r");

    writeFileSync(path, yamlConfig("gpt-model-r", true), "utf8");
    expect(service.read().model).toBe("gpt-model-r");

    writeFileSync(path, yamlConfig("gpt-5.4-mini", true), "utf8");
    expect(service.read().model).toBe("gpt-5.4-mini");

    writeFileSync(path, "provider: invalid", "utf8");
    expect(service.read().model).toBe("gpt-5.4-mini");
    expect(warnings).toHaveLength(1);
  });
});

describe("turn summary model chain", () => {
  const input = { userText: "요청", assistantText: "응답", previousSummaries: [] };
  const chainConfig: TurnSummaryConfig = {
    ...CONFIG,
    model: "gpt-model-o",
    turnStages: [
      { backend: "claude", model: "model-tango" },
      { backend: "antigravity", model: "gemini-4-november" },
      { backend: "codex", model: "gpt-model-o" },
    ],
    sessionStages: [
      { backend: "claude", model: "model-tango" },
      { backend: "codex", model: "gpt-model-r" },
    ],
    reasoningEffort: "xhigh",
    timeoutMs: 30_000,
    maxAttempts: 2,
    fallbackTimeoutMs: 75_000,
  };
  const coded = (code: string, message = code) => Object.assign(new Error(message), { code });
  const ok = (model: string, content = "요약") => ({
    content, model, latencyMs: 1, attempts: 1, spawnDurationMs: 1, peakConcurrentSpawns: 1,
  });

  function build(options: {
    claude?: () => unknown;
    antigravity?: () => unknown;
    codex?: () => unknown;
    antigravityEnabled?: () => boolean;
    purpose?: "turn" | "session";
  } = {}) {
    const claude = { generate: vi.fn(async (request: { model: string }) => (options.claude ?? (() => ok(request.model)))()) };
    const antigravity = { generate: vi.fn(async (request: { model: string }) => (options.antigravity ?? (() => ok(request.model)))()) };
    const codex = { generate: vi.fn(async (_prompt: string, config: TurnSummaryConfig, _options?: unknown) => (options.codex ?? (() => ok(config.model)))()) };
    const info = vi.fn();
    const chain = new ModelChainTurnSummarizer({
      purpose: options.purpose ?? "turn",
      claude: claude as never,
      antigravity: antigravity as never,
      codex: codex as never,
      info,
      ...(options.antigravityEnabled === undefined ? {} : { antigravityEnabled: options.antigravityEnabled }),
    });
    return { chain, claude, antigravity, codex, info };
  }

  it("uses claude first and calls neither antigravity nor codex when it succeeds", async () => {
    const { chain, claude, antigravity, codex } = build();
    const result = await chain.summarize(input, chainConfig);
    expect(result).toMatchObject({ content: "요약", model: "model-tango" });
    expect(claude.generate).toHaveBeenCalledTimes(1);
    expect(claude.generate.mock.calls[0]![0]).toMatchObject({
      model: "model-tango", reasoningEffort: "xhigh", timeoutMs: 30_000, maxAttempts: 2,
    });
    expect(antigravity.generate).not.toHaveBeenCalled();
    expect(codex.generate).not.toHaveBeenCalled();
  });

  it("omits effort for a catalog preset without supported efforts and retains it for one that supports them", async () => {
    const settings = summarySettingsReader({
      turn: { enabled: true, model_presets: ["claude-nova"] },
      session: { enabled: false, model_presets: [] },
    });
    const path = fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url));
    const service = new TurnSummaryConfigService(path, { warn: vi.fn() }, sampleModelCatalogStore(), settings);
    const { chain, claude } = build();
    await chain.summarize(input, service.read());
    expect(claude.generate.mock.calls[0]![0]).not.toHaveProperty("reasoningEffort");
    settings.set({ turn: { enabled: true, model_presets: ["claude-tango"] }, session: { enabled: false, model_presets: [] } });
    await chain.summarize(input, service.read());
    expect(claude.generate.mock.calls[1]![0]).toHaveProperty("reasoningEffort");
  });

  it.each(["CLAUDE_USAGE_LIMIT", "CLAUDE_UNAVAILABLE"])(
    "moves on to gemini-4-november on %s with the fallback time limit and a single attempt",
    async (code) => {
      const { chain, antigravity, codex, info } = build({ claude: () => { throw coded(code); } });
      const result = await chain.summarize(input, chainConfig, {
        outputSchema: { type: "object" },
      });
      expect(result).toMatchObject({ model: "gemini-4-november" });
      expect(antigravity.generate).toHaveBeenCalledTimes(1);
      expect(antigravity.generate.mock.calls[0]![0]).toMatchObject({
        model: "gemini-4-november",
        reasoningEffort: "high",
        timeoutMs: 75_000,
        maxAttempts: 1,
        outputSchema: { type: "object" },
      });
      expect(codex.generate).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(expect.stringContaining(code));
    },
  );

  it("moves on to codex with the request model when antigravity is rate limited too", async () => {
    const { chain, codex } = build({
      claude: () => { throw coded("CLAUDE_USAGE_LIMIT"); },
      antigravity: () => { throw coded("ANTIGRAVITY_RATE_LIMITED"); },
    });
    const result = await chain.summarize(input, chainConfig);
    expect(result).toMatchObject({ model: "gpt-model-o" });
    expect(codex.generate).toHaveBeenCalledTimes(1);
    expect(codex.generate.mock.calls[0]![1]).toMatchObject({ model: "gpt-model-o", timeoutMs: 75_000 });
    expect(codex.generate.mock.calls[0]![2]).toMatchObject({ maxAttempts: 1 });
  });

  it.each(["codex", "antigravity"] as const)("continues past a real unavailable %s executor", async (backend) => {
    for (const failure of ["authentication", "missing executable"]) {
      const dir = trackTempDir(join(tmpdir(), "summary-unavailable-"));
      const command = join(dir, "cli");
      if (failure === "authentication") {
        const output = backend === "codex"
          ? { type: "turn.failed", error: { message: "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header" } }
          : { event: "result", result: { status: "ERROR", error: "authentication failed or timed out" } };
        writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(output)}'\nexit 1\n`, { mode: 0o755 });
      }
      const next = { generate: vi.fn(async () => ok("next")) };
      const chain = new ModelChainTurnSummarizer({ purpose: "turn", claude: next as never,
        codex: new CodexExecTurnSummarizer({ codexPath: command }),
        antigravity: new AntigravityEphemeralExecutor({ agyPath: command }) });
      await expect(chain.generate("prompt", { ...chainConfig, turnStages: [
        { backend, model: "first" }, { backend: "claude", model: "next" },
      ] })).resolves.toMatchObject({ model: "next" });
      expect(next.generate).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["codex", "CODEX_TIMEOUT"], ["codex", "CODEX_EXEC_FAILED"],
    ["antigravity", "ANTIGRAVITY_TIMEOUT"], ["antigravity", "ANTIGRAVITY_EXEC_FAILED"],
  ] as const)("ends the chain on %s %s", async (backend, code) => {
    const { chain, claude } = build({ [backend]: () => { throw coded(code); } });
    const config = { ...chainConfig, turnStages: [
      { backend, model: "first" }, { backend: "claude" as const, model: "next" },
    ] };
    await expect(chain.generate("prompt", config)).rejects.toMatchObject({ cause: { code } });
    expect(claude.generate).not.toHaveBeenCalled();
  });

  it("moves on after a timeout when the handoff flag is set", async () => {
    const { chain, antigravity } = build({ claude: () => { throw coded("CLAUDE_TIMEOUT"); } });
    const result = await chain.summarize(input, { ...chainConfig, fallbackOnAnyError: ["turn"] });
    expect(result.model).toBe("gemini-4-november");
    expect(antigravity.generate).toHaveBeenCalledTimes(1);
  });

  it("keeps the enabled session chain's timeout behavior when only turn fallback is enabled", async () => {
    const { chain, codex } = build({ purpose: "session", claude: () => { throw coded("CLAUDE_TIMEOUT"); } });
    await expect(chain.summarize(input, { ...chainConfig, fallbackOnAnyError: ["turn"] })).rejects.toMatchObject({ cause: { code: "CLAUDE_TIMEOUT" } });
    expect(codex.generate).not.toHaveBeenCalled();
  });

  it("does not move on when claude times out", async () => {
    const { chain, antigravity, codex } = build({ claude: () => { throw coded("CLAUDE_TIMEOUT"); } });
    await expect(chain.summarize(input, chainConfig)).rejects.toMatchObject({ cause: { code: "CLAUDE_TIMEOUT" } });
    expect(antigravity.generate).not.toHaveBeenCalled();
    expect(codex.generate).not.toHaveBeenCalled();
  });

  it("skips antigravity when it is switched off and goes straight to codex", async () => {
    const { chain, antigravity, codex } = build({
      claude: () => { throw coded("CLAUDE_USAGE_LIMIT"); },
      antigravityEnabled: () => false,
    });
    await chain.generate("prompt", chainConfig);
    expect(antigravity.generate).not.toHaveBeenCalled();
    expect(codex.generate).toHaveBeenCalledTimes(1);
  });

  it("keeps every attempted stage error in the chain when all stages fail", async () => {
    const { chain } = build({
      claude: () => { throw coded("CLAUDE_USAGE_LIMIT"); },
      antigravity: () => { throw coded("ANTIGRAVITY_RATE_LIMITED"); },
      codex: () => { throw coded("CODEX_EXEC_FAILED"); },
    });
    const error = await chain.summarize(input, chainConfig).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: "TurnSummaryExecutionError" });
    expect(isTurnSummaryUsageLimitError(error)).toBe(true);
    expect(isTurnSummaryUsageLimitError(coded("CODEX_EXEC_FAILED"))).toBe(false);
  });

  it("runs a lone codex stage first, with the request limits and the stage's model", async () => {
    const { chain, claude, codex } = build();
    await chain.generate("prompt", {
      ...chainConfig, turnStages: [{ backend: "codex", model: "gpt-model-q2" }],
    }, { maxAttempts: 1 });
    expect(claude.generate).not.toHaveBeenCalled();
    expect(codex.generate.mock.calls[0]![1]).toMatchObject({ model: "gpt-model-q2", timeoutMs: 30_000 });
    expect(codex.generate.mock.calls[0]![2]).toMatchObject({ maxAttempts: 1 });
  });

  it("does not run a codex stage after a stage that already succeeded", async () => {
    const { chain, codex } = build();
    await chain.generate("prompt", chainConfig);
    expect(codex.generate).not.toHaveBeenCalled();
  });

  it("follows the session order for a session chain, which leaves antigravity out", async () => {
    const { chain, antigravity, codex } = build({
      purpose: "session",
      claude: () => { throw coded("CLAUDE_USAGE_LIMIT"); },
    });
    const result = await chain.generate("prompt", chainConfig);
    expect(antigravity.generate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ model: "gpt-model-r" });
    expect(codex.generate.mock.calls[0]![1]).toMatchObject({ model: "gpt-model-r", timeoutMs: 75_000 });
  });

  it("walks a list that does not end on codex and ends in error when its last stage is out of quota", async () => {
    const { chain } = build({
      claude: () => { throw coded("CLAUDE_USAGE_LIMIT"); },
      antigravity: () => { throw coded("ANTIGRAVITY_RATE_LIMITED"); },
    });
    const error = await chain.generate("prompt", {
      ...chainConfig, turnStages: chainConfig.turnStages.slice(0, 2),
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: "TurnSummaryExecutionError" });
    expect(isTurnSummaryUsageLimitError(error)).toBe(true);
  });

  it("ends as a provider-unavailable skip when no listed stage is usable", async () => {
    const { chain, antigravity, codex } = build({ antigravityEnabled: () => false });
    await expect(chain.generate("prompt", {
      ...chainConfig, turnStages: [{ backend: "antigravity", model: "gemini-4-november" }],
    })).rejects.toBeInstanceOf(TurnSummaryProviderUnavailableError);
    await expect(chain.generate("prompt", { ...chainConfig, turnStages: [] }))
      .rejects.toBeInstanceOf(TurnSummaryProviderUnavailableError);
    expect(antigravity.generate).not.toHaveBeenCalled();
    expect(codex.generate).not.toHaveBeenCalled();
  });
});

describe("turn summary child process env", () => {
  it("removes every billing-switch key and preserves OAuth discovery variables", () => {
    const env = sanitizeChildProcessEnv({
      HOME: "/oauth-home",
      CODEX_HOME: "/codex-home",
      PATH: "/bin",
      ANTHROPIC_API_KEY: "anthropic",
      OPENAI_API_KEY: "openai",
      TURN_SUMMARY_OPENAI_KEY: "summary",
    });

    expect(env).toEqual({
      HOME: "/oauth-home",
      CODEX_HOME: "/codex-home",
      PATH: "/bin",
    });
    expect(findBlockedChildProcessEnvKeys({
      OPENAI_API_KEY: "",
      TURN_SUMMARY_OPENAI_KEY: "x",
    })).toEqual(["OPENAI_API_KEY", "TURN_SUMMARY_OPENAI_KEY"]);
  });
});

describe("Codex turn summary provider", () => {
  it("resolves the process-manager-safe HOME install when PATH is narrow", () => {
    const home = trackTempDir(join(tmpdir(), "turn-summary-codex-home-"));
    tempDirs.push(home);
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    const codexPath = join(bin, "codex");
    writeFileSync(codexPath, "#!/bin/sh\n", "utf8");
    chmodSync(codexPath, 0o755);

    expect(resolveCodexCliPath(null, {
      HOME: home,
      PATH: join(home, "process-manager-bin"),
    })).toEqual({
      path: codexPath,
      source: "HOME_LOCAL_BIN",
    });
  });

  it("uses the configured Codex CLI path before PATH discovery", () => {
    addVirtualFile("/configured/codex");
    expect(resolveCodexCliPath("/configured/codex", {
      PATH: "/usr/bin",
    })).toEqual({
      path: "/configured/codex",
      source: "CODEX_CLI_PATH",
    });
  });

  it("finds the Homebrew prefixes on Darwin when HOME candidates are absent", () => {
    addVirtualFile("/opt/homebrew/bin/codex");
    addVirtualFile("/usr/local/bin/codex");

    expect(resolveCodexCliPath(null, { PATH: "" }, "darwin")).toEqual({
      path: "/opt/homebrew/bin/codex",
      source: "HOMEBREW_ARM64_BIN",
    });

    resetVirtualFs();
    addVirtualFile("/opt/homebrew/bin/codex", false);
    addVirtualFile("/usr/local/bin/codex");

    expect(resolveCodexCliPath(null, { PATH: "" }, "darwin")).toEqual({
      path: "/usr/local/bin/codex",
      source: "HOMEBREW_INTEL_BIN",
    });
  });

  it("keeps the HOME install ahead of the Homebrew prefixes on Darwin", () => {
    const home = trackTempDir(join(tmpdir(), "turn-summary-codex-darwin-home-"));
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    const codexPath = join(bin, "codex");
    writeFileSync(codexPath, "#!/bin/sh\n", "utf8");
    chmodSync(codexPath, 0o755);
    addVirtualFile("/opt/homebrew/bin/codex");

    expect(resolveCodexCliPath(null, {
      HOME: home,
      PATH: "",
    }, "darwin")).toEqual({
      path: codexPath,
      source: "HOME_LOCAL_BIN",
    });
  });

  it("always builds an ephemeral JSON OAuth invocation", () => {
    const invocation = buildCodexExecInvocation({
      codexPath: "codex",
      workspaceDir: "/tmp/summary",
      model: "gpt-5.4-mini",
      reasoningEffort: "high",
      processEnv: {
        HOME: "/oauth-home",
        OPENAI_API_KEY: "must-not-leak",
        TURN_SUMMARY_OPENAI_KEY: "must-not-leak",
      },
    });

    expect(invocation.command).toBe("codex");
    expect(invocation.args).toEqual([
      "exec",
      "--ephemeral",
      "--json",
      "--ignore-rules",
      "--ignore-user-config",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--model",
      "gpt-5.4-mini",
      "--cd",
      "/tmp/summary",
      "--config",
      'model_reasoning_effort="high"',
      "-",
    ]);
    expect(invocation.env.HOME).toBe("/oauth-home");
    expect(invocation.env.OPENAI_API_KEY).toBeUndefined();
    expect(invocation.env.TURN_SUMMARY_OPENAI_KEY).toBeUndefined();
  });

  it("passes max to the Codex CLI as the model reasoning effort", () => {
    const invocation = buildCodexExecInvocation({
      codexPath: "codex",
      workspaceDir: "/tmp/ephemeral-max",
      model: "gpt-model-o2",
      reasoningEffort: "max",
      processEnv: { HOME: "/oauth-home" },
    });

    expect(invocation.args).toContain("gpt-model-o2");
    expect(invocation.args).toContain('model_reasoning_effort="max"');
    expect(invocation.args).toContain("--ephemeral");
  });

  it("parses the last assistant item and only available usage fields", () => {
    expect(parseCodexJsonl([
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "첫 답" },
      }),
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 12, output_tokens: 3 },
      }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "최종 요약" },
      }),
    ].join("\n"))).toEqual({
      content: "최종 요약",
      usage: { input_tokens: 12, output_tokens: 3 },
    });
  });

  it("retries once without reusing a session workspace", async () => {
    const execute = vi.fn()
      .mockRejectedValueOnce(new Error("first"))
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          type: "item.completed",
          item: { type: "agent_message", text: "성공" },
        }),
        stderr: "",
      });
    const summarizer = new CodexExecTurnSummarizer({
      codexPath: "codex",
      processPort: { execute },
      processEnv: { HOME: "/oauth-home" },
      nowMs: vi.fn()
        .mockReturnValueOnce(100)
        .mockReturnValueOnce(110)
        .mockReturnValueOnce(130)
        .mockReturnValueOnce(140)
        .mockReturnValueOnce(150)
        .mockReturnValueOnce(170),
    });

    await expect(summarizer.summarize({
      userText: "요청",
      assistantText: "응답",
      previousSummaries: [],
    }, CONFIG)).resolves.toMatchObject({
      content: "성공",
      attempts: 2,
      latencyMs: 70,
      spawnDurationMs: 50,
      peakConcurrentSpawns: 1,
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]?.[2]).toBe(30_000);
    expect(execute.mock.calls[0]?.[0].cwd).not.toBe(execute.mock.calls[1]?.[0].cwd);
  });

  it("passes a structured output schema to the same ephemeral Codex execution path", async () => {
    let schema: unknown;
    const execute = vi.fn(async (invocation) => {
      const flagIndex = invocation.args.indexOf("--output-schema");
      if (flagIndex >= 0) {
        const schemaPath = invocation.args[flagIndex + 1];
        schema = JSON.parse(readFileSync(schemaPath, "utf8"));
      }
      return {
        stdout: JSON.stringify({
          type: "item.completed",
          item: {
            type: "agent_message",
            text: "{\"narrative\":\"[T1] 시작했다.\",\"highlight\":\"핵심\"}",
          },
        }),
        stderr: "",
      };
    });
    const summarizer = new CodexExecTurnSummarizer({
      codexPath: "codex",
      processPort: { execute },
      processEnv: { HOME: "/oauth-home" },
    });

    await summarizer.generate("스토리", CONFIG, {
      maxAttempts: 1,
      outputSchema: {
        type: "object",
        required: ["narrative", "highlight"],
      },
    });

    expect(schema).toEqual({
      type: "object",
      required: ["narrative", "highlight"],
    });
    expect(execute.mock.calls[0]?.[0].args).toContain("--ephemeral");
  });

  it("forwards a turn summary's optional output schema through the Codex provider", async () => {
    let schema: unknown;
    const execute = vi.fn(async (invocation) => {
      const flagIndex = invocation.args.indexOf("--output-schema");
      if (flagIndex >= 0) {
        const schemaPath = invocation.args[flagIndex + 1];
        schema = JSON.parse(readFileSync(schemaPath, "utf8"));
      }
      return {
        stdout: JSON.stringify({
          type: "item.completed",
          item: {
            type: "agent_message",
            text: JSON.stringify({ summary: "요약" }),
          },
        }),
        stderr: "",
      };
    });
    const summarizer = new CodexExecTurnSummarizer({
      codexPath: "codex",
      processPort: { execute },
      processEnv: { HOME: "/oauth-home" },
    });
    const outputSchema = {
      type: "object",
      additionalProperties: false,
      required: ["summary", "standing_instructions"],
    };

    await summarizer.summarize({
      userText: "요청",
      assistantText: "응답",
      previousSummaries: [],
    }, CONFIG, { outputSchema });

    expect(schema).toEqual(outputSchema);
    expect(execute.mock.calls[0]?.[0].args).toContain("--output-schema");
  });

  it("shares one spawn limiter between turn summaries and story folds", async () => {
    const oneAtATime = { ...CONFIG, codexConcurrencyLimit: 1 };
    const releases: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    const execute = vi.fn(async () =>
      await new Promise<{ stdout: string; stderr: string }>((resolve) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        releases.push(() => {
          active -= 1;
          resolve({
            stdout: JSON.stringify({
              type: "item.completed",
              item: { type: "agent_message", text: "완료" },
            }),
            stderr: "",
          });
        });
      })
    );
    const summarizer = new CodexExecTurnSummarizer({
      codexPath: "codex",
      processPort: { execute },
      processEnv: { HOME: "/oauth-home" },
    });

    const turn = summarizer.summarize({
      userText: "요청",
      assistantText: "응답",
      previousSummaries: [],
    }, oneAtATime);
    const story = summarizer.generate("스토리", oneAtATime, {
      maxAttempts: 1,
    });

    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    releases.shift()?.();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(maxActive).toBe(1);
    releases.shift()?.();
    await Promise.all([turn, story]);
  });

  it("queues bursts above the configured global spawn limit", async () => {
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const execute = vi.fn(async () =>
      await new Promise<{ stdout: string; stderr: string }>((resolve) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        releases.push(() => {
          active -= 1;
          resolve({
            stdout: JSON.stringify({
              type: "item.completed",
              item: { type: "agent_message", text: "요약" },
            }),
            stderr: "",
          });
        });
      })
    );
    const summarizer = new CodexExecTurnSummarizer({
      codexPath: "codex",
      processPort: { execute },
      processEnv: { HOME: "/oauth-home" },
    });

    const calls = Array.from({ length: 3 }, () =>
      summarizer.summarize({
        userText: "요청",
        assistantText: "응답",
        previousSummaries: [],
      }, CONFIG)
    );

    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(active).toBe(2);
    releases.shift()?.();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
    expect(maxActive).toBe(2);
    releases.splice(0).forEach((release) => release());

    const results = await Promise.all(calls);
    expect(
      results.every(
        (result) =>
          (result.peakConcurrentSpawns ?? 0) >= 1 &&
          (result.peakConcurrentSpawns ?? 0) <= 2,
      ),
    ).toBe(true);
    expect(
      Math.max(...results.map((result) => result.peakConcurrentSpawns ?? 0)),
    ).toBe(2);
  });
});

describe("OpenAI API turn summary provider", () => {
  it("uses chat.completions with the configured model, temperature zero, and no SDK retries", async () => {
    const execute = vi.fn().mockResolvedValue({
      choices: [{ message: { content: "API 요약" } }],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 4,
        prompt_tokens_details: { cached_tokens: 5 },
      },
    });
    const summarizer = new OpenAiApiTurnSummarizer({
      client: { execute },
      nowMs: vi.fn()
        .mockReturnValueOnce(100)
        .mockReturnValueOnce(130),
    });

    const apiConfig = {
      ...CONFIG,
      provider: "openai-api" as const,
      model: "gpt-5.4-mini-test",
    };
    await expect(summarizer.summarize({
      userText: "요청",
      assistantText: "응답",
      previousSummaries: [],
    }, apiConfig)).resolves.toEqual({
      content: "API 요약",
      model: "gpt-5.4-mini-test",
      latencyMs: 30,
      attempts: 1,
      usage: {
        input_tokens: 20,
        cached_input_tokens: 5,
        output_tokens: 4,
      },
    });
    expect(execute).toHaveBeenCalledWith({
      model: "gpt-5.4-mini-test",
      temperature: 0,
      messages: [{ role: "user", content: expect.any(String) }],
    }, {
      timeout: 30_000,
      maxRetries: 0,
    });
  });
});

function yamlConfig(model: string, enabled: boolean): string {
  return [
    `enabled: ${enabled}`,
    `instruction: "${CONFIG.instruction}"`,
    `story_instruction: "${CONFIG.storyInstruction}"`,
    `story_fold_threshold: ${CONFIG.storyFoldThreshold}`,
    `story_fold_batch_size: ${CONFIG.storyFoldBatchSize}`,
    `story_fold_max_batches_per_run: ${CONFIG.storyFoldMaxBatchesPerRun}`,
    `story_completed_fold_max_summaries: ${CONFIG.storyCompletedFoldMaxSummaries}`,
    `story_completion_grace_ms: ${CONFIG.storyCompletionGraceMs}`,
    `story_completion_min_summaries: ${CONFIG.storyCompletionMinSummaries}`,
    `story_completion_sweep_interval_ms: ${CONFIG.storyCompletionSweepIntervalMs}`,
    `story_narrative_max_chars: ${CONFIG.storyNarrativeMaxChars}`,
    `story_timeout_ms: ${CONFIG.storyTimeoutMs}`,
    `fallback_timeout_ms: ${CONFIG.fallbackTimeoutMs}`,
    `story_fold_failure_cooldown_ms: ${CONFIG.storyFoldFailureCooldownMs}`,
    `catch_up_interval_ms: ${CONFIG.catchUpIntervalMs}`,
    `catch_up_window_hours: ${CONFIG.catchUpWindowHours}`,
    `catch_up_max_jobs_per_round: ${CONFIG.catchUpMaxJobsPerRound}`,
    "provider: codex",
    `model: ${model}`,
    "reasoning_effort: high",
    `instruction_extraction_model: gpt-model-q2`,
    `instruction_extraction_reasoning_effort: ${CONFIG.instructionExtractionReasoningEffort}`,
    "timeout_ms: 30000",
    "max_attempts: 2",
    "codex_concurrency_limit: 2",
    "codepoint_limit: 6000",
    "history_limit: 5",
    "excluded_folder_ids:",
    ...CONFIG.excludedFolderIds.map((id) => `  - ${id}`),
    "",
  ].join("\n");
}
