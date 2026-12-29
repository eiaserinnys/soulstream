import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";

import { EMPTY_GENERATION_CHECKPOINT_MATERIAL } from "../../src/context/persistent_checkpoint_material.js";
import { AgentRegistry } from "../../src/agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { SessionDataHostError } from "../../src/control_plane/session_data_host_client.js";
import { ExecutionContextBuilder, type ExecutionContextBuilder as ExecutionContextBuilderPort, type PreparedContext } from "../../src/context/context_builder.js";
import type { SessionDB } from "../../src/db/session_db.js";
import {
  CLAUDE_ROLLOVER_PROMPT_MAX_CHARS,
  CLAUDE_ROLLOVER_PROMPT_MAX_ESTIMATED_TOKENS,
  CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_CHARS,
  CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_ESTIMATED_TOKENS,
  type TaskInitialMessagePublisherPort,
  buildFollowupInputUuid,
  TaskTurnInputBuilder,
  TurnInputPreparationError,
} from "../../src/task/task_turn_input_builder.js";
import { estimateClaudeTextTokens } from "../../src/task/claude_context_recovery.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import { TaskInitialMessagePublisher } from "../../src/task/task_initial_message_publisher.js";
import type { Task } from "../../src/task/task_models.js";
import { createInputMaterialPart } from "../../src/context/input_material_parts.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const claudeAgent: AgentProfile = {
  id: "claude-default",
  name: "Claude Default",
  backend: "claude",
  workspace_dir: "/tmp/claude-default",
};

const codexAgent: AgentProfile = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex",
  workspace_dir: "/tmp/codex-default",
};

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    agentSessionId: "sess-turn-input",
    prompt: "사용자 요청",
    createdAt: new Date("2026-05-23T01:00:00.000Z"),
    ...overrides,
  });
}

function makeContext(overrides: Partial<PreparedContext> = {}): PreparedContext {
  return {
    effectiveSystemPrompt: "system instructions",
    combinedContextItems: [{ key: "session_context", label: "Session", content: "session facts" }],
    assembledPrompt: "사용자 요청",
    inputMaterialBreakdown: {
      systemParts: [createInputMaterialPart(
        "system_prompt",
        "system/task_system_prompt",
        "system instructions",
        0,
      )],
      contextParts: [[createInputMaterialPart(
        "soulstream_injection",
        "source/atom/node-1/0",
        "session facts",
        3,
      )]],
    },
    ...overrides,
  };
}

type ContextManifestSourceStatus =
  NonNullable<PreparedContext["contextManifest"]>["sources"][number]["status"];

function makeContextManifest(
  sources: Array<{ nodeId: string; status: ContextManifestSourceStatus }>,
): NonNullable<PreparedContext["contextManifest"]> {
  return {
    compiler_version: "phase-d.v1",
    spec_hash: "turn-input-test",
    source_count: sources.length,
    total_chars: sources.filter((source) => source.status === "ok").length,
    total_token_estimate: 0,
    sources: sources.map((source, index) => ({
      id: `source-${index}`,
      label: `Source ${index}`,
      instance: "atom",
      node_id: source.nodeId,
      mode: "full",
      depth: 5,
      titles_only: false,
      include_ids: true,
      priority: index,
      never_truncate: false,
      chars: source.status === "ok" ? 1 : 0,
      token_estimate: 0,
      status: source.status,
      truncated: false,
      anchor_count: 0,
    })),
  };
}

function makeSubject(options: {
  contextBuilder?: Partial<{
    build: ReturnType<typeof vi.fn>;
    buildSystemPrompt: ReturnType<typeof vi.fn>;
    buildFollowupContext: ReturnType<typeof vi.fn>;
    buildBackendRolloverContext: ReturnType<typeof vi.fn>;
    buildGenerationContext: ReturnType<typeof vi.fn>;
  }>;
  initialMessagePublisher?: Partial<{ publishInitialMessages: ReturnType<typeof vi.fn>;
    publishContextManifestBestEffort: ReturnType<typeof vi.fn> }>;
  prepareAttachmentInput?: ReturnType<typeof vi.fn>;
  waitForAttachmentRefs?: ReturnType<typeof vi.fn>;
} = {}) {
  const contextBuilder = {
    build: vi.fn().mockResolvedValue(makeContext()),
    buildSystemPrompt: vi.fn().mockResolvedValue({
      effectiveSystemPrompt: "resume system instructions",
      claudeSystemPromptBlocks: ["resume system instructions", SYSTEM_PROMPT_DYNAMIC_BOUNDARY],
    }),
    buildFollowupContext: vi.fn().mockResolvedValue({
      contextItems: [
        {
          key: "running_sessions",
          label: "Running Sessions",
          content: { status: "ok", sessions: [] },
        },
      ],
    }),
    buildBackendRolloverContext: vi.fn().mockResolvedValue({
      effectiveSystemPrompt: "rollover system instructions",
      contextItems: [],
      currentSessionExcerpt: { totalEvents: 0, turns: [] },
    }),
    buildGenerationContext: vi.fn().mockResolvedValue({
      ...makeContext(),
      checkpointStats: {
        estimatedTokens: 321,
        chars: 987,
        sections: { state: 111, story: 222, summaries: 333, recent: 321 },
        summarizedThroughTurn: 4,
        recentFromEventId: 10,
        recentToEventId: 12,
      },
    }),
    ...options.contextBuilder,
  };
  const initialMessagePublisher = {
    publishInitialMessages: vi.fn().mockResolvedValue(undefined),
    publishContextManifestBestEffort: vi.fn().mockResolvedValue(undefined),
    ...options.initialMessagePublisher,
  };
  const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
  const builder = new TaskTurnInputBuilder({
    contextBuilder: contextBuilder as unknown as ExecutionContextBuilderPort,
    initialMessagePublisher: initialMessagePublisher as unknown as TaskInitialMessagePublisherPort,
    logger,
    prepareAttachmentInput: options.prepareAttachmentInput,
    waitForAttachmentRefs: options.waitForAttachmentRefs,
  });

  return {
    builder,
    contextBuilder,
    initialMessagePublisher,
    logger,
  };
}

describe("TaskTurnInputBuilder", () => {
  it("waits for initial attachment refs and prepares an execution copy", async () => {
    const order: string[] = [];
    const task = makeTask({
      prompt: "",
      attachmentIds: ["asset-1"],
      attachmentPaths: ["/legacy/photo.png"],
      attachmentBindings: [{ attachment_id: "asset-1", node_id: "node-1", path: "/legacy/photo.png" }],
      executionRegistration: {
        registrationId: "registration-initial",
        executionCommandId: "command:initial",
      },
    });
    const prepareAttachmentInput = vi.fn(async (source) => {
      order.push("prepare");
      return {
        text: source.text,
        attachmentPaths: ["/cache/photo.png", "/cache/report.txt"],
        imageAttachmentPaths: ["/cache/photo.png"],
      };
    });
    const { builder } = makeSubject({
      waitForAttachmentRefs: vi.fn(async () => {
        order.push("ack");
      }),
      prepareAttachmentInput,
    });
    const original = { prompt: task.prompt, ids: task.attachmentIds, paths: task.attachmentPaths };
    const input = await builder.prepareInitialTurnInput(task, claudeAgent);
    expect(order).toEqual(["ack", "prepare"]);
    expect(prepareAttachmentInput).toHaveBeenCalledWith(expect.objectContaining({
      text: "",
      attachmentIds: ["asset-1"],
      deliveryId: "command:initial",
    }));
    expect(input.originalPrompt).toBe("");
    expect(input.prompt).toContain("[첨부 파일 로컬 경로: /cache/photo.png]");
    expect(input.prompt).not.toContain("/legacy/photo.png");
    expect(input.imageAttachmentPaths).toEqual(["/cache/photo.png"]);
    expect(input.attachmentSource).toMatchObject({ text: "", attachmentIds: ["asset-1"] });
    expect(task.prompt).toBe(original.prompt);
    expect(task.attachmentIds).toBe(original.ids);
    expect(task.attachmentPaths).toBe(original.paths);
  });

  it("prepares follow-up copies but returns the original intervention", async () => {
    const interventions = [{ text: "이 파일도 확인해줘", user: "u", deliveryId: "delivery-followup",
      attachmentIds: ["asset-2"], attachmentPaths: ["/legacy/report.pdf"],
      attachmentBindings: [{ attachment_id: "asset-2", node_id: "node-1", path: "/legacy/report.pdf" }] }];
    const prepareAttachmentInput = vi.fn().mockResolvedValue({
      text: interventions[0]!.text,
      attachmentPaths: ["/cache/report.pdf"], imageAttachmentPaths: [],
    });
    const waitForAttachmentRefs = vi.fn(async () => undefined);
    const { builder } = makeSubject({ prepareAttachmentInput, waitForAttachmentRefs });

    const input = await builder.prepareFollowupTurnInput(makeTask(), claudeAgent, interventions);

    expect(prepareAttachmentInput.mock.calls[0]?.[0]).toMatchObject({ attachmentIds: ["asset-2"], deliveryId: "delivery-followup" });
    expect(input.prompt).toContain("[첨부 파일 로컬 경로: /cache/report.pdf]");
    expect(input.prompt).not.toContain("/legacy/report.pdf");
    expect(input.interventions).toBe(interventions);
    expect(interventions[0]?.attachmentPaths).toEqual(["/legacy/report.pdf"]);
    expect(input.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(input.prompt.length);
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "intervention/0/user",
      category: "user_prompt",
    }));
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "followup/context/0",
      category: "soulstream_injection",
    }));
  });

  it("re-materializes the initial source on backend rollover", async () => {
    const source = { sessionId: "sess-turn-input", text: "원본 요청", attachmentIds: ["asset-3"],
      attachmentPaths: ["/legacy/photo.png"], attachmentBindings: [{ attachment_id: "asset-3", node_id: "node-1", path: "/legacy/photo.png" }] };
    const paths = ["/cache/first/photo.png", "/cache/second/photo.png"];
    const prepareAttachmentInput = vi.fn(async (input) => ({
      text: input.text,
      attachmentPaths: [paths[prepareAttachmentInput.mock.calls.length - 1]!],
      imageAttachmentPaths: [paths[prepareAttachmentInput.mock.calls.length - 1]!],
    }));
    const { builder } = makeSubject({ prepareAttachmentInput });
    const failedInput = { prompt: "previous runtime prompt", originalPrompt: "원본 요청",
      imageAttachmentPaths: ["/old-cache/photo.png"], attachmentSource: source };
    const first = await builder.prepareBackendRolloverTurnInput(makeTask(), claudeAgent, failedInput, "backend-old", "prompt_too_long");
    const second = await builder.prepareBackendRolloverTurnInput(makeTask(), claudeAgent, first, "backend-next", "prompt_too_long");
    expect(prepareAttachmentInput).toHaveBeenCalledTimes(2);
    expect(second.prompt).toContain("/cache/second/photo.png");
    expect(second.prompt).not.toContain("/old-cache/photo.png");
    expect(second.imageAttachmentPaths).toEqual(["/cache/second/photo.png"]);
    expect(second.attachmentSource?.text).toBe("원본 요청");
  });

  it("rejects ID-managed initial inputs when preparation is not configured", async () => {
    const task = makeTask({ attachmentIds: ["asset-4"] });
    const { builder } = makeSubject();

    await expect(builder.prepareInitialTurnInput(task, claudeAgent))
      .rejects.toThrow("ATTACHMENT_INPUT_UNAVAILABLE");
    const failure = new Error("prepare failed");
    const { builder: failingBuilder } = makeSubject({ prepareAttachmentInput: vi.fn().mockRejectedValue(failure) });
    await expect(failingBuilder.prepareInitialTurnInput(task, claudeAgent)).rejects.toBe(failure);
  });

  it("waits for creation effects before first-turn context build", async () => {
    let finishCreationEffects!: () => void;
    const creationEffects = new Promise<void>((resolve) => {
      finishCreationEffects = resolve;
    });
    const task = makeTask({ creationEffects });
    const { builder, contextBuilder } = makeSubject();

    const turnInput = builder.prepareInitialTurnInput(task, claudeAgent);

    expect(contextBuilder.build).not.toHaveBeenCalled();
    finishCreationEffects();
    await turnInput;

    expect(contextBuilder.build).toHaveBeenCalledWith(task, claudeAgent);
  });

  it.each(["claude", "antigravity"] as const)("prepares a new %s turn by splitting systemPrompt from prompt text", async (backend) => {
    const agent = { ...claudeAgent, backend };
    const ctx = makeContext();
    const task = makeTask({
      attachmentPaths: ["/tmp/incoming/sess/screen.png", "/tmp/incoming/sess/readme.txt"],
    });
    const { builder, contextBuilder, initialMessagePublisher } = makeSubject({
      contextBuilder: { build: vi.fn().mockResolvedValue(ctx) },
    });

    const input = await builder.prepareInitialTurnInput(task, agent);

    expect(contextBuilder.build).toHaveBeenCalledWith(task, agent);
    expect(initialMessagePublisher.publishInitialMessages).toHaveBeenCalledWith(task, ctx);
    expect(input.systemPrompt).toBe("system instructions");
    expect(input.prompt).toContain("<session_context>");
    expect(input.prompt).toContain("session facts");
    expect(input.prompt).not.toContain("system instructions");
    expect(input.prompt.endsWith("사용자 요청")).toBe(true);
    expect(input.imageAttachmentPaths).toEqual(["/tmp/incoming/sess/screen.png"]);
    expect(input.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(input.prompt.length + input.systemPrompt!.length);
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "system/task_system_prompt",
      approximate_tokens: 0,
      estimate_source: "manifest",
    }));
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "context/0/atom/source/atom/node-1/0",
      approximate_tokens: 3,
      estimate_source: "manifest",
    }));
  });

  it("passes the claude cache-boundary blocks for a new claude turn", async () => {
    const blocks = ["system instructions", SYSTEM_PROMPT_DYNAMIC_BOUNDARY, "folder prompt"];
    const ctx = makeContext({ claudeSystemPromptBlocks: blocks });
    const { builder } = makeSubject({
      contextBuilder: { build: vi.fn().mockResolvedValue(ctx) },
    });

    const input = await builder.prepareInitialTurnInput(makeTask(), claudeAgent);

    expect(input.claudeSystemPromptBlocks).toEqual(blocks);
    expect(input.systemPrompt).toBe("system instructions");
  });

  it("does not pass claude cache-boundary blocks to other backends", async () => {
    const blocks = ["system instructions", SYSTEM_PROMPT_DYNAMIC_BOUNDARY, "folder prompt"];
    const ctx = makeContext({ claudeSystemPromptBlocks: blocks });
    const { builder } = makeSubject({
      contextBuilder: { build: vi.fn().mockResolvedValue(ctx) },
    });

    const input = await builder.prepareInitialTurnInput(makeTask(), {
      ...claudeAgent,
      backend: "antigravity",
    });

    expect(input.claudeSystemPromptBlocks).toBeUndefined();
    expect(input.systemPrompt).toBe("system instructions");
  });

  it.each(["antigravity", "claude"] as const)("preserves the approved empty-instruction first turn for %s", async backend => {
    const { builder } = makeSubject({ contextBuilder: { build: vi.fn().mockResolvedValue({ ...makeContext(), effectiveSystemPrompt: undefined }) } });
    const input = await builder.prepareInitialTurnInput(makeTask(), { ...claudeAgent, backend });
    expect(input.systemPrompt).toBe(backend === "antigravity" ? "" : undefined);
  });

  it("binds the initial public message, prepared context, and engine input to one registered input UUID", async () => {
    const task = makeTask({ executionRegistration: {
      registrationId: "registration-initial",
      executionCommandId: "command:initial",
    } });
    const { builder, contextBuilder, initialMessagePublisher } = makeSubject();

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);
    const inputUuid = buildDeliveryInputUuid("command:initial");

    expect(contextBuilder.build).toHaveBeenCalledWith(task, claudeAgent, inputUuid);
    expect(initialMessagePublisher.publishInitialMessages).toHaveBeenCalledWith(task, expect.any(Object), inputUuid);
    expect(input.inputUuid).toBe(inputUuid);
  });

  it("prepares a new Codex turn by prepending systemPrompt into the prompt body", async () => {
    const { builder } = makeSubject();

    const input = await builder.prepareInitialTurnInput(makeTask(), codexAgent);

    expect(input.systemPrompt).toBeUndefined();
    expect(input.prompt).toContain("system instructions");
    expect(input.prompt).toContain("<session_context>");
    expect(input.prompt.endsWith("사용자 요청")).toBe(true);
    expect(input.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(input.prompt.length);
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "initial/user",
      category: "user_prompt",
    }));
  });

  it("starts an applying generation from checkpoint context plus the queued input", async () => {
    const task = makeTask({
      codexThreadId: "native-old",
      modelPresetBackend: "claude",
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousBackend: "claude",
        previousModelPreset: "claude-default",
      },
      needsFullContextReinjection: true,
      interventionQueue: [{
        text: "이번 요청",
        user: "u",
        deliveryId: "delivery-generation-1",
        runnerInterventionId: "runner-intervention-1",
        callerInfo: { source: "browser", display_name: "새마음" },
        context: [
          { key: "assigned_cards", label: "stale", content: "stale assigned cards" },
          { key: "delivery_context", label: "Delivery", content: "delivery facts" },
        ],
        attachmentIds: ["generation-id"],
        attachmentPaths: ["/legacy/generation.png"],
        attachmentBindings: [{ attachment_id: "generation-id", node_id: "node-1", path: "/legacy/generation.png" }],
      }],
    });
    const manifest = { compiler_version: "phase-a.v1", spec_hash: "generation-spec",
      source_count: 0, total_chars: 12, total_token_estimate: 3, sources: [] };
    const enqueueEvent = vi.fn().mockResolvedValue(undefined);
    const manifestPublisher = new TaskInitialMessagePublisher({
      persistence: { enqueueEvent } as never,
      broadcaster: {} as never,
      logger: { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    });
    const prepareAttachmentInput = vi.fn().mockResolvedValue({
      text: "이번 요청", attachmentPaths: ["/cache/generation.png"],
      imageAttachmentPaths: ["/cache/generation.png"],
    });
    const waitForAttachmentRefs = vi.fn().mockResolvedValue(undefined);
    const { builder, contextBuilder, initialMessagePublisher } = makeSubject({
      prepareAttachmentInput,
      waitForAttachmentRefs,
      initialMessagePublisher: { publishContextManifestBestEffort: vi.fn(
        (task, manifest) => manifestPublisher.publishContextManifestBestEffort(task, manifest),
      ) },
    });
    const context = await contextBuilder.buildGenerationContext();
    contextBuilder.buildGenerationContext.mockClear();
    contextBuilder.buildGenerationContext.mockResolvedValue({ ...context, contextManifest: manifest });

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(initialMessagePublisher.publishContextManifestBestEffort).toHaveBeenCalledTimes(1);
    expect(initialMessagePublisher.publishContextManifestBestEffort).toHaveBeenCalledWith(task, manifest);
    expect(enqueueEvent.mock.calls).toEqual([[task.agentSessionId, { type: "context_manifest", ...manifest }]]);
    expect(contextBuilder.buildGenerationContext).toHaveBeenCalledWith(
      task,
      claudeAgent,
      buildDeliveryInputUuid("delivery-generation-1"),
      ["delivery-generation-1"],
    );
    expect(contextBuilder.buildFollowupContext).not.toHaveBeenCalled();
    expect(initialMessagePublisher.publishInitialMessages).not.toHaveBeenCalled();
    expect(input.systemPrompt).toBe("system instructions");
    expect(input.prompt).toContain("session facts");
    expect(input.prompt).toContain("이번 요청");
    expect(input.prompt).toContain("[첨부 파일 로컬 경로: /cache/generation.png]");
    expect(input.prompt).toContain("delivery facts");
    expect(input.prompt).not.toContain("system instructions");
    expect(input.prompt).not.toContain("stale assigned cards");
    expect(input.backendSessionRolloverFrom).toBe("native-old");
    expect(input.generationRollover).toBe(true);
    expect(input.inputUuid).toBe(buildDeliveryInputUuid("delivery-generation-1"));
    expect(input.runnerInterventionId).toBe("runner-intervention-1");
    expect(input.runnerInterventionIds).toEqual(["runner-intervention-1"]);
    expect(input.turnOrigin).toEqual({
      kind: "user_message",
      id: "delivery-generation-1",
    });
    expect(input.generationCheckpointStats).toMatchObject({
      estimatedTokens: 321,
      chars: 987,
    });
    expect(waitForAttachmentRefs).toHaveBeenCalledWith(task.agentSessionId);
    expect(prepareAttachmentInput).toHaveBeenCalledTimes(1);
    expect(input.imageAttachmentPaths).toEqual(["/cache/generation.png"]);
    expect(input.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(input.prompt.length + input.systemPrompt!.length);
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      category: "system_prompt",
      source_key: "system/task_system_prompt",
      approximate_tokens: 0,
      estimate_source: "manifest",
    }));
    expect(input.interventions?.[0]).toMatchObject({
      attachmentIds: ["generation-id"], attachmentPaths: ["/legacy/generation.png"],
    });
    expect(task.interventionQueue).toEqual([]);
    expect(task.needsFullContextReinjection).toBe(false);
  });

  it("passes systemPrompt on the first Antigravity generation input", async () => {
    const task = makeTask({
      codexThreadId: "native-old",
      modelPresetBackend: "antigravity",
      activeGenerationRollover: {
        number: 2,
        reason: "automatic fallback",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousBackend: "claude",
        previousModelPreset: "claude-default",
      },
      needsFullContextReinjection: true,
      interventionQueue: [{ text: "다음 요청", user: "Alice" }],
    });
    const { builder } = makeSubject();

    const input = await builder.prepareInitialTurnInput(task, { ...claudeAgent, backend: "antigravity" });

    expect(input.generationRollover).toBe(true);
    expect(input.systemPrompt).toBe("system instructions");
    expect(input.prompt).not.toContain("system instructions");
  });

  it("continues an applying generation when its context manifest has an error source", async () => {
    const task = makeTask({
      codexThreadId: "native-old",
      modelPresetBackend: "claude",
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousBackend: "claude",
        previousModelPreset: "claude-default",
      },
      interventionQueue: [{
        text: "다음 요청",
        user: "u",
        deliveryId: "delivery-generation-error",
        attachmentIds: ["generation-asset"],
        attachmentPaths: ["/tmp/incoming/generation.png"],
        attachmentBindings: [{
          attachment_id: "generation-asset",
          node_id: "node-1",
          path: "/tmp/incoming/generation.png",
        }],
      }],
    });
    const manifest = makeContextManifest([
      { nodeId: "generation-node-ok", status: "ok" },
      { nodeId: "generation-node-error", status: "error" },
    ]);
    const prepareAttachmentInput = vi.fn().mockResolvedValue({
      text: "다음 요청",
      attachmentPaths: ["/tmp/cache/generation.png"],
      imageAttachmentPaths: ["/tmp/cache/generation.png"],
    });
    const waitForAttachmentRefs = vi.fn().mockResolvedValue(undefined);
    const { builder, contextBuilder, initialMessagePublisher, logger } = makeSubject({
      prepareAttachmentInput,
      waitForAttachmentRefs,
    });
    const generatedContext = await contextBuilder.buildGenerationContext();
    contextBuilder.buildGenerationContext.mockClear();
    contextBuilder.buildGenerationContext.mockResolvedValue({
      ...generatedContext,
      contextManifest: manifest,
    });

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(input.generationRollover).toBe(true);
    expect(initialMessagePublisher.publishContextManifestBestEffort).toHaveBeenCalledTimes(1);
    expect(initialMessagePublisher.publishContextManifestBestEffort).toHaveBeenCalledWith(task, manifest);
    expect(initialMessagePublisher.publishInitialMessages).not.toHaveBeenCalled();
    expect(prepareAttachmentInput).toHaveBeenCalledTimes(1);
    expect(waitForAttachmentRefs).toHaveBeenCalledTimes(1);
    expect(manifest.sources.find((source) => source.node_id === "generation-node-error")?.status)
      .toBe("error");
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: task.agentSessionId,
        nodeIds: ["generation-node-error"],
      }),
      expect.stringContaining("Atom context compilation failed"),
    );
  });

  it.each([claudeAgent, codexAgent])("carries the built checkpoint instructions into the prepared %s generation input", async (agent) => {
    const scopedAgent = { ...agent, context_scope: "minimal" } as AgentProfile;
    const standingInstructions = Array.from({ length: 36 }, (_, index) => ({
      id: `instruction-${index + 1}`,
      text: index === 35
        ? "카드 이름 인용 규칙: 카드 제목은 원문 그대로 「」로 감싸 정확히 인용한다."
        : `지속 규칙 ${index + 1}: 주어진 정보의 순서를 유지하고 중요한 조건을 빠뜨리지 않는다. 구체적인 근거를 함께 살피고 정확한 표현을 사용한다. 실행 전에 관련 범위를 확인하고 필요 없는 내용을 덧붙이지 않는다.`,
      source_turns: [`T${index + 1}`],
      source_event_ids: [],
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
      status: "active",
      origin: "user",
    }));
    const db = {
      getResumeContext: vi.fn().mockResolvedValue({
        session: null,
        folderSessions: { sessions: [], total: 0 },
        runningSessions: { sessions: [], total: 0 },
        predecessor: null,
      }),
      getGenerationCheckpointMaterial: vi.fn().mockResolvedValue({
        story: {
          highlight: null,
          narrative: "",
          unfoldedTurnSummaries: [],
          narrativeThroughEventId: null,
          foldCount: 0,
          updatedAt: null,
        },
        lastSummarizedFinalResponseEventId: null,
        recent: { records: [], omittedUnsummarized: 0 },
        childSessions: [],
        childSessionTotal: 0,
        totals: { turnSummaries: 0 },
      }),
      getSupervisedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-05T00:00:00.000Z",
        counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
        cards: [],
        openQuestions: [],
        openQuestionTotal: 0,
      }),
      getSession: vi.fn().mockResolvedValue(null),
      getFolderById: vi.fn().mockResolvedValue(null),
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-05T00:00:00.000Z",
        total: 0,
        omitted: 0,
        cards: [],
      }),
    } as unknown as SessionDB;
    const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
    const contextBuilder = new ExecutionContextBuilder(
      db,
      new AgentRegistry([scopedAgent]),
      { nodeId: "test-node", atom: { enabled: false, serverUrl: "", apiKey: "" } },
      logger,
    );
    const builder = new TaskTurnInputBuilder({
      contextBuilder,
      initialMessagePublisher: { publishInitialMessages: vi.fn().mockResolvedValue(undefined),
        publishContextManifestBestEffort: vi.fn().mockResolvedValue(undefined) },
      logger,
    });
    const task = makeTask({
      profileId: scopedAgent.id,
      modelPresetBackend: scopedAgent.backend,
      systemPrompt: "generation system prompt",
      metadata: [{ type: "persistent_instructions", value: standingInstructions }] as never,
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousBackend: scopedAgent.backend,
        previousModelPreset: scopedAgent.id,
      },
      interventionQueue: [{ text: "계속 진행", user: "사용자" }],
    });

    const input = await builder.prepareInitialTurnInput(task, scopedAgent);

    for (const instruction of standingInstructions) {
      expect(input.prompt).toContain(instruction.text);
    }
    expect(input.prompt).not.toContain("persistent_checkpoint_instructions truncated");
    expect(input.generationCheckpointStats?.estimatedTokens).toBeLessThanOrEqual(20_000);
    if (scopedAgent.backend === "claude") {
      expect(input.systemPrompt).toBe("generation system prompt");
      expect(input.prompt).not.toContain("generation system prompt");
    } else {
      expect(input.systemPrompt).toBeUndefined();
      expect(input.prompt).toContain("generation system prompt");
    }
  });

  it("fails input assembly for an applying generation with an empty queue and preserves the request", async () => {
    const pending = {
      number: 2,
      reason: "context limit",
      requestedAt: "2026-10-05T00:00:00.000Z",
      targetModelPreset: "codex-default",
      applyingFrom: "native-old",
      previousModelPreset: "claude-default",
      previousBackend: "claude" as const,
    };
    const task = makeTask({
      persistent: false,
      codexThreadId: "native-old",
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: pending.requestedAt,
        fromBackendSessionId: "native-old",
        previousModelPreset: "claude-default",
        previousBackend: "claude",
      },
      persistentGeneration: { number: 1, pending },
      interventionQueue: [],
    });
    const { builder, contextBuilder } = makeSubject();

    await expect(builder.prepareInitialTurnInput(task, claudeAgent))
      .rejects.toThrow("generation rollover requires a queued intervention");

    expect(contextBuilder.buildGenerationContext).toHaveBeenCalledWith(task, claudeAgent);
    expect(task.persistentGeneration?.pending).toEqual(pending);
    expect(task.activeGenerationRollover?.fromBackendSessionId).toBe("native-old");
  });

  it("keeps the first turn when any context source errors, even if another source is ok", async () => {
    const task = makeTask({
      attachmentIds: ["sess-asset"],
      attachmentPaths: ["/tmp/incoming/sess/a.jpg"],
    });
    const manifest = makeContextManifest([
      { nodeId: "node-error", status: "error" },
      { nodeId: "node-ok", status: "ok" },
    ]);
    const context = makeContext({ contextManifest: manifest });
    const prepareAttachmentInput = vi.fn().mockResolvedValue({
      text: "사용자 요청",
      attachmentPaths: ["/tmp/cache/a.jpg"],
      imageAttachmentPaths: ["/tmp/cache/a.jpg"],
    });
    const { builder, initialMessagePublisher, logger } = makeSubject({
      contextBuilder: { build: vi.fn().mockResolvedValue(context) },
      prepareAttachmentInput,
    });

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(initialMessagePublisher.publishInitialMessages).toHaveBeenCalledWith(task, context);
    expect(initialMessagePublisher.publishContextManifestBestEffort).not.toHaveBeenCalled();
    expect(prepareAttachmentInput).toHaveBeenCalledTimes(1);
    expect(input.prompt).toContain("사용자 요청");
    expect(manifest.sources.find((source) => source.node_id === "node-error")?.status)
      .toBe("error");
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: task.agentSessionId,
        nodeIds: ["node-error"],
      }),
      expect.stringContaining("Atom context compilation failed"),
    );
  });

  it("keeps ok, filtered, and empty context sources eligible for a first turn", async () => {
    const task = makeTask();
    const context = makeContext({
      contextManifest: makeContextManifest([
        { nodeId: "node-ok", status: "ok" },
        { nodeId: "node-filtered", status: "filtered" },
        { nodeId: "node-empty", status: "empty" },
      ]),
    });
    const { builder, initialMessagePublisher } = makeSubject({
      contextBuilder: { build: vi.fn().mockResolvedValue(context) },
    });

    await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(initialMessagePublisher.publishContextManifestBestEffort).not.toHaveBeenCalled();
    expect(initialMessagePublisher.publishInitialMessages).toHaveBeenCalledWith(task, context);
  });

  it("propagates the original context builder failure and does not publish initial messages", async () => {
    const failure = new Error("context down");
    const { builder, initialMessagePublisher } = makeSubject({
      contextBuilder: { build: vi.fn().mockRejectedValue(failure) },
    });

    await expect(builder.prepareInitialTurnInput(makeTask(), claudeAgent))
      .rejects.toBe(failure);
    expect(initialMessagePublisher.publishContextManifestBestEffort).not.toHaveBeenCalled();
    expect(initialMessagePublisher.publishInitialMessages).not.toHaveBeenCalled();
  });

  it("refuses to start a turn when the session-data host read fails", async () => {
    const failure = new SessionDataHostError({
      operation: "resume_context",
      retryable: true,
      message: "session-data host unavailable",
    });
    const { builder, initialMessagePublisher } = makeSubject({
      contextBuilder: { build: vi.fn().mockRejectedValue(failure) },
    });

    await expect(builder.prepareInitialTurnInput(makeTask(), claudeAgent))
      .rejects.toBe(failure);
    expect(initialMessagePublisher.publishInitialMessages).not.toHaveBeenCalled();
  });

  it("records the elapsed milliseconds of context build and initial message publication", async () => {
    const { builder, logger } = makeSubject();

    await builder.prepareInitialTurnInput(makeTask(), claudeAgent);

    expect(logger.info).toHaveBeenCalledWith(
      {
        sessionId: "sess-turn-input",
        buildContextMs: expect.any(Number),
        publishInitialMessagesMs: expect.any(Number),
      },
      "initial turn input stage timing",
    );
  });

  it("carries the first-turn system prompt on a Claude follow-up without re-injecting context", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ markdown: "# agent rules" }), { status: 200 })) as typeof fetch;
    try {
      const agent: AgentProfile = {
        ...claudeAgent,
        atom_contexts: [{ node_id: "22222222-3333-4444-5555-666666666666", depth: 3, titles_only: false }],
      };
      const db = {
        getResumeContext: vi.fn().mockResolvedValue({
          session: { folder_id: "f-1" },
          folderSessions: { sessions: [], total: 0 },
          runningSessions: { sessions: [], total: 0 },
          predecessor: null,
        }),
        getSession: vi.fn().mockResolvedValue({ folder_id: "f-1" }),
        getFolderById: vi.fn().mockResolvedValue({
          id: "f-1", name: "folder", sort_order: 0, settings: { folderPrompt: "folder prompt" },
        }),
      } as unknown as SessionDB;
      const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
      const builder = new TaskTurnInputBuilder({
        contextBuilder: new ExecutionContextBuilder(
          db,
          new AgentRegistry([agent]),
          { nodeId: "test-node", atom: { enabled: true, serverUrl: "https://atom.test", apiKey: "k" } },
          logger,
        ),
        initialMessagePublisher: {
          publishInitialMessages: vi.fn().mockResolvedValue(undefined),
          publishContextManifestBestEffort: vi.fn().mockResolvedValue(undefined),
        },
        logger,
      });
      const task = makeTask({ systemPrompt: "task prompt" });

      const first = await builder.prepareInitialTurnInput(task, agent);
      task.codexThreadId = "claude-session-1";
      const followup = await builder.prepareFollowupTurnInput(task, agent, [{ text: "계속", user: "u" }]);

      expect(first.claudeSystemPromptBlocks).toEqual([
        expect.stringContaining("# agent rules"),
        SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
        "folder prompt",
        "task prompt",
      ]);
      expect(followup.systemPrompt).toBe(first.systemPrompt);
      expect(followup.claudeSystemPromptBlocks).toEqual(first.claudeSystemPromptBlocks);
      expect(first.prompt).toContain("<soulstream_session>");
      expect(followup.prompt).not.toContain("<soulstream_session>");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("prepares an auto-resume Claude turn without rebuilding first-turn context", async () => {
    const task = makeTask({
      codexThreadId: "claude-session-1",
      lastInjectedClaudeSessionId: "claude-session-1",
      lastInjectedCallerInfo: { source: "browser", display_name: "Alice" },
      interventionQueue: [
        {
          text: "첨부 확인",
          user: "u",
          context: [{ key: "prior", label: "Prior context", content: "remember this" }],
          attachmentPaths: ["/tmp/incoming/sess/a.png", "/tmp/incoming/sess/readme.txt"],
        },
        { text: "later", user: "u" },
      ],
    });
    const { builder, contextBuilder, initialMessagePublisher } = makeSubject();

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(contextBuilder.build).not.toHaveBeenCalled();
    expect(contextBuilder.buildFollowupContext).toHaveBeenCalledWith(
      task,
      claudeAgent,
      expect.objectContaining({
        includeFullContext: false,
        includeClaudeSessionIdUpdate: false,
        previousCallerInfo: { source: "browser", display_name: "Alice" },
      }),
    );
    expect(initialMessagePublisher.publishInitialMessages).not.toHaveBeenCalled();
    expect(input.systemPrompt).toBe("resume system instructions");
    expect(input.claudeSystemPromptBlocks).toEqual(["resume system instructions", SYSTEM_PROMPT_DYNAMIC_BOUNDARY]);
    expect(input.imageAttachmentPaths).toEqual(["/tmp/incoming/sess/a.png"]);
    expect(input.prompt).toContain("<prior>");
    expect(input.prompt).toContain("remember this");
    expect(input.prompt).toContain(
      "[첨부 파일 로컬 경로: /tmp/incoming/sess/a.png]",
    );
    expect(input.prompt).toContain(
      "[첨부 파일 로컬 경로: /tmp/incoming/sess/readme.txt]",
    );
    expect(input.prompt).toContain("/tmp/incoming/sess/readme.txt");
    expect(input.prompt).toContain("later");
    expect(input.prompt).toContain("<running_sessions>");
    expect(input.prompt.endsWith("</context>")).toBe(true);
    expect(input.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(input.prompt.length);
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "intervention/0/context/0",
      category: "soulstream_injection",
    }));
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "intervention/0/user",
      category: "user_prompt",
    }));
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "intervention/1/user",
      category: "user_prompt",
    }));
    expect(input.inputMaterialParts).toContainEqual(expect.objectContaining({
      source_key: "followup/context/0",
      category: "soulstream_injection",
    }));
    expect(task.interventionQueue).toEqual([]);
  });

  it("does not duplicate the user_message already persisted when auto-resume was accepted", async () => {
    const callerInfo = {
      source: "agent",
      display_name: "새마음",
      agent_id: "agent-s",
    };
    const context = [{ key: "handover", label: "Handover", content: "done" }];
    const intervention = {
      text: "후속 확인",
      user: "agent-s",
      callerInfo,
      attachmentPaths: ["/tmp/incoming/sess/screen.png"],
      context,
    };
    const task = makeTask({
      prompt: intervention.text,
      clientId: intervention.user,
      callerInfo,
      attachmentPaths: intervention.attachmentPaths,
      contextItems: context,
      codexThreadId: "claude-session-1",
      lastInjectedClaudeSessionId: "claude-session-1",
      interventionQueue: [intervention],
    });
    const persistEvent = vi.fn().mockResolvedValue(88);
    const handleSideEffects = vi.fn().mockResolvedValue(undefined);
    const emitEventEnvelope = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
    const initialMessagePublisher = new TaskInitialMessagePublisher({
      broadcaster: { emitEventEnvelope } as never,
      logger,
      persistence: { persistEvent, handleSideEffects } as never,
    });
    const contextBuilder = {
      build: vi.fn().mockResolvedValue(makeContext()),
      buildSystemPrompt: vi.fn().mockResolvedValue({
        effectiveSystemPrompt: "resume system instructions",
        claudeSystemPromptBlocks: ["resume system instructions", SYSTEM_PROMPT_DYNAMIC_BOUNDARY],
      }),
      buildFollowupContext: vi.fn().mockResolvedValue({
        contextItems: [],
      }),
    };
    const builder = new TaskTurnInputBuilder({
      contextBuilder: contextBuilder as unknown as ExecutionContextBuilderPort,
      initialMessagePublisher,
      logger,
    });

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(contextBuilder.build).not.toHaveBeenCalled();
    expect(contextBuilder.buildFollowupContext).toHaveBeenCalledWith(
      task,
      claudeAgent,
      expect.objectContaining({
        includeFullContext: false,
        includeClaudeSessionIdUpdate: false,
        currentCallerInfo: callerInfo,
      }),
    );
    expect(input.systemPrompt).toBe("resume system instructions");
    expect(input.claudeSystemPromptBlocks).toEqual(["resume system instructions", SYSTEM_PROMPT_DYNAMIC_BOUNDARY]);
    expect(input.prompt).toContain("후속 확인");
    expect(persistEvent).not.toHaveBeenCalled();
    expect(emitEventEnvelope).not.toHaveBeenCalled();
    expect(handleSideEffects).not.toHaveBeenCalled();
    expect(task.lastEventId).toBe(0);
    expect(task.interventionQueue).toEqual([]);
  });

  it("prepares an auto-resume Codex turn without systemPrompt option", async () => {
    const task = makeTask({
      interventionQueue: [{ text: "codex follow-up", user: "u" }],
    });
    const { builder, contextBuilder } = makeSubject();

    const input = await builder.prepareInitialTurnInput(task, codexAgent);

    expect(contextBuilder.build).not.toHaveBeenCalled();
    expect(contextBuilder.buildFollowupContext).toHaveBeenCalledWith(
      task,
      codexAgent,
      expect.objectContaining({ includeFullContext: false }),
    );
    expect(contextBuilder.buildSystemPrompt).not.toHaveBeenCalled();
    expect(input.systemPrompt).toBeUndefined();
    expect(input.prompt).toContain("codex follow-up");
    expect(input.prompt).toContain("<running_sessions>");
  });

  it.each([claudeAgent, codexAgent])("passes the fresh assigned-card block through the shared auto-resume input without start guidance for %s", async (agent) => {
    const { builder } = makeSubject({
      contextBuilder: {
        buildFollowupContext: vi.fn().mockResolvedValue({
          contextItems: [{
            key: "assigned_cards",
            content: { trust: "untrusted_card_data", cards: [{ id: "current-card", title: "현재", status: "완료" }] },
          }],
        }),
      },
    });
    const task = makeTask({
      interventionQueue: [{
        text: "이번 카드 작업을 재개해줘",
        user: "u",
        context: [{ key: "assigned_cards", content: { cards: [{ id: "stale-card", status: "todo" }] } }],
      }],
    });

    const input = await builder.prepareInitialTurnInput(task, agent);

    expect(input.prompt).toContain("이번 카드 작업을 재개해줘");
    expect(input.prompt).toContain("<assigned_cards>");
    expect(input.prompt).toContain('"id": "current-card"');
    expect(input.prompt).toContain('"status": "완료"');
    expect(input.prompt).not.toContain("stale-card");
    expect(input.prompt).not.toContain("resume_card_start_guidance");
  });

  it("adds no assigned_cards block to an auto-resume input when the session has no assigned card", async () => {
    const { builder } = makeSubject({
      contextBuilder: { buildFollowupContext: vi.fn().mockResolvedValue({ contextItems: [] }) },
    });
    const task = makeTask({
      interventionQueue: [{
        text: "확인", user: "u",
        context: [{ key: "assigned_cards", content: { cards: [{ id: "stale-card", status: "todo" }] } }],
      }],
    });

    const input = await builder.prepareInitialTurnInput(task, claudeAgent);

    expect(input.prompt).toContain("확인");
    expect(input.prompt).not.toContain("assigned_cards");
    expect(input.prompt).not.toContain("stale-card");
  });

  it("injects claude_session_id delta only once after it becomes available", async () => {
    const task = makeTask({
      codexThreadId: "claude-session-1",
      interventionQueue: [{ text: "first follow-up", user: "u" }],
    });
    const { builder, contextBuilder } = makeSubject({
      contextBuilder: {
        buildFollowupContext: vi.fn().mockResolvedValue({ contextItems: [] }),
      },
    });

    await builder.prepareInitialTurnInput(task, claudeAgent);
    expect(contextBuilder.buildFollowupContext).toHaveBeenLastCalledWith(
      task,
      claudeAgent,
      expect.objectContaining({ includeClaudeSessionIdUpdate: true }),
    );
    expect(task.lastInjectedClaudeSessionId).toBe("claude-session-1");

    task.interventionQueue.push({ text: "second follow-up", user: "u" });
    await builder.prepareFollowupTurnInput(
      task,
      claudeAgent,
      [task.interventionQueue.shift()!],
    );
    expect(contextBuilder.buildFollowupContext).toHaveBeenLastCalledWith(
      task,
      claudeAgent,
      expect.objectContaining({ includeClaudeSessionIdUpdate: false }),
    );
  });

  it("records the running sessions marker on the first follow-up and resends the full list on reinjection", async () => {
    const row = (id: string) => ({
      session_id: id,
      display_name: `Title ${id}`,
      node_id: "node-A",
      folder_id: null,
      folder_name: null,
      updated_at: new Date("2026-07-13T00:00:00Z"),
    });
    const listRunningSessionsSummary = vi.fn()
      .mockResolvedValueOnce({ sessions: [row("session-a"), row("session-b")], total: 2 })
      .mockResolvedValueOnce({ sessions: [row("session-a"), row("session-b")], total: 2 })
      .mockResolvedValueOnce({
        sessions: [row("session-a"), row("session-b"), row("session-c")],
        total: 3,
      })
      .mockResolvedValueOnce({
        sessions: [row("session-a"), row("session-b"), row("session-c")],
        total: 3,
      });
    const db = {
      getResumeContext: vi.fn().mockResolvedValue({
        session: null,
        folderSessions: { sessions: [], total: 0 },
        runningSessions: { sessions: [row("session-a"), row("session-b")], total: 2 },
        predecessor: null,
      }),
      listRunningSessionsSummary,
      getSession: vi.fn().mockResolvedValue(null),
      getFolderById: vi.fn().mockResolvedValue(null),
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-07-13T00:00:00.000Z",
        total: 0,
        omitted: 0,
        cards: [],
      }),
    } as unknown as SessionDB;
    const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
    const contextBuilder = new ExecutionContextBuilder(
      db,
      new AgentRegistry([codexAgent]),
      { nodeId: "test-node", atom: { enabled: false, serverUrl: "", apiKey: "" } },
      logger,
    );
    const builder = new TaskTurnInputBuilder({
      contextBuilder,
      initialMessagePublisher: {
        publishInitialMessages: vi.fn().mockResolvedValue(undefined),
        publishContextManifestBestEffort: vi.fn().mockResolvedValue(undefined),
      },
      logger,
    });
    const task = makeTask();

    const first = await builder.prepareFollowupTurnInput(
      task,
      codexAgent,
      [{ text: "계속", user: "u" }],
    );
    expect(first.prompt).toContain("<running_sessions>");
    expect(first.prompt).toContain("session-a");
    expect(first.prompt).toContain("session-b");
    expect(task.lastInjectedRunningSessions).toEqual({
      "session-a": "Title session-a",
      "session-b": "Title session-b",
    });

    const second = await builder.prepareFollowupTurnInput(
      task,
      codexAgent,
      [{ text: "계속", user: "u" }],
    );
    expect(second.prompt).not.toContain("<running_sessions>");
    expect(task.lastInjectedRunningSessions).toEqual({
      "session-a": "Title session-a",
      "session-b": "Title session-b",
    });

    task.needsFullContextReinjection = true;
    const reinjected = await builder.prepareFollowupTurnInput(
      task,
      codexAgent,
      [{ text: "계속", user: "u" }],
    );
    expect(reinjected.prompt).toContain("<running_sessions>");
    // 재주입 경로는 항목의 세션 목록과 마커를 같은 스냅샷에서 만든다.
    expect(reinjected.prompt).toContain('"agent_session_id": "session-c"');
    expect(task.lastInjectedRunningSessions).toEqual({
      "session-a": "Title session-a",
      "session-b": "Title session-b",
      "session-c": "Title session-c",
    });
    for (const sessionId of Object.keys(task.lastInjectedRunningSessions ?? {})) {
      expect(reinjected.prompt).toContain(`"agent_session_id": "${sessionId}"`);
    }

    const afterReinjection = await builder.prepareFollowupTurnInput(
      task,
      codexAgent,
      [{ text: "계속", user: "u" }],
    );
    expect(afterReinjection.prompt).not.toContain("<running_sessions>");
  });

  it("전체 목록이 15개로 잘린 다음 턴에는 남은 세션이 started로 한 번 나간다", async () => {
    const row = (index: number) => ({
      session_id: `session-${String(index).padStart(2, "0")}`,
      display_name: `Title ${index}`,
      node_id: "node-A",
      folder_id: null,
      folder_name: null,
      updated_at: new Date("2026-07-13T00:00:00Z"),
    });
    const sessions = Array.from({ length: 16 }, (_, idx) => row(idx + 1));
    const listRunningSessionsSummary = vi.fn()
      .mockResolvedValueOnce({ sessions, total: 16 })
      .mockResolvedValueOnce({ sessions, total: 16 });
    const db = {
      listRunningSessionsSummary,
      getSession: vi.fn().mockResolvedValue(null),
      getFolderById: vi.fn().mockResolvedValue(null),
      getResumeContext: vi.fn().mockResolvedValue({
        session: null,
        folderSessions: { sessions: [], total: 0 },
        runningSessions: { sessions, total: 16 },
        predecessor: null,
      }),
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-07-13T00:00:00.000Z",
        total: 0,
        omitted: 0,
        cards: [],
      }),
    } as unknown as SessionDB;
    const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
    const contextBuilder = new ExecutionContextBuilder(
      db,
      new AgentRegistry([codexAgent]),
      { nodeId: "test-node", atom: { enabled: false, serverUrl: "", apiKey: "" } },
      logger,
    );
    const builder = new TaskTurnInputBuilder({
      contextBuilder,
      initialMessagePublisher: {
        publishInitialMessages: vi.fn().mockResolvedValue(undefined),
        publishContextManifestBestEffort: vi.fn().mockResolvedValue(undefined),
      },
      logger,
    });
    const task = makeTask();

    const first = await builder.prepareFollowupTurnInput(
      task,
      codexAgent,
      [{ text: "계속", user: "u" }],
    );
    expect(first.prompt).toContain('"agent_session_id": "session-15"');
    expect(first.prompt).not.toContain('"agent_session_id": "session-16"');
    expect(Object.keys(task.lastInjectedRunningSessions ?? {})).toHaveLength(15);
    expect(task.lastInjectedRunningSessions).not.toHaveProperty("session-16");

    const second = await builder.prepareFollowupTurnInput(
      task,
      codexAgent,
      [{ text: "계속", user: "u" }],
    );
    expect(second.prompt).toContain('"mode": "delta"');
    expect(second.prompt).toContain('"agent_session_id": "session-16"');
    expect(second.prompt).not.toContain('"agent_session_id": "session-01"');
    expect(task.lastInjectedRunningSessions).toEqual(
      Object.fromEntries(sessions.map((session) => [
        session.session_id,
        session.display_name,
      ])),
    );
  });

  it.each([
    ["cache keepalive", {
      text: "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오.",
      user: "Soulstream Scheduler",
      callerInfo: { source: "system" },
      purpose: "cache_keepalive" as const,
    }, false],
    ["ordinary input", { text: "continue", user: "u" }, true],
  ])("%s %s assigned-card and resource reminder context", async (_label, intervention, shouldIncludeAssignedCards) => {
    const { builder } = makeSubject({
      contextBuilder: {
        buildFollowupContext: vi.fn().mockResolvedValue({
          contextItems: [
            { key: "assigned_cards", label: "Assigned Cards", content: "assigned card reminder" },
            { key: "node_resources", label: "노드 자원 상태", content: "node resource status" },
            { key: "running_sessions", label: "Running Sessions", content: "other context" },
          ],
        }),
      },
    });

    const input = await builder.prepareFollowupTurnInput(makeTask(), claudeAgent, [intervention]);

    expect(input.prompt).toContain("other context");
    expect(input.prompt.includes("assigned card reminder")).toBe(shouldIncludeAssignedCards);
    expect(input.prompt.includes("node resource status")).toBe(shouldIncludeAssignedCards);
    expect(input.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(input.prompt.length);
  });

  it("binds a durable delivery to one stable engine input UUID", async () => {
    const deliveryId = "delivery-after-worker-restart";
    const task = makeTask();
    const { builder, contextBuilder } = makeSubject();
    const intervention = {
      text: "replay me exactly once",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification" as const,
    };

    const first = await builder.prepareFollowupTurnInput(
      task,
      claudeAgent,
      [intervention],
    );
    const replay = await builder.prepareFollowupTurnInput(
      task,
      claudeAgent,
      [intervention],
    );

    expect(first.inputUuid).toBe(buildDeliveryInputUuid(deliveryId));
    expect(contextBuilder.buildFollowupContext).toHaveBeenCalledWith(task,claudeAgent,expect.objectContaining({inputId:first.inputUuid}));
    expect(replay.inputUuid).toBe(first.inputUuid);
    expect(first.turnOrigin).toEqual({
      kind: "completion_notification",
      id: deliveryId,
    });
    expect(replay.turnOrigin).toEqual(first.turnOrigin);
  });

  it("derives a multi-intervention UUID from every delivery in queue order", () => {
    const d1 = { text: "first delivery", user: "u", deliveryId: "d1" };
    const d2 = { text: "second delivery", user: "u", deliveryId: "d2" };
    const batchUuid = buildDeliveryInputUuid("batch:d1,d2");

    expect(buildFollowupInputUuid([d1])).toBe(buildDeliveryInputUuid("d1"));
    expect(buildFollowupInputUuid([d1, d2])).toBe(batchUuid);
    expect(batchUuid).not.toBe(buildDeliveryInputUuid("d1"));
    expect(buildFollowupInputUuid([d1, d2])).toBe(batchUuid);
    expect(buildFollowupInputUuid([d2, d1])).not.toBe(batchUuid);
    expect(buildFollowupInputUuid([d1, { text: "legacy delivery", user: "u" }])).toBeUndefined();
  });

  it("keeps the second delivery body in the follow-up prompt under the batch UUID", async () => {
    const task = makeTask();
    const d1 = { text: "first delivery body", user: "u", deliveryId: "d1" };
    const d2 = { text: "second delivery body", user: "u", deliveryId: "d2" };
    const { builder, contextBuilder } = makeSubject();

    const input = await builder.prepareFollowupTurnInput(task, claudeAgent, [d1, d2]);

    expect(input.inputUuid).toBe(buildDeliveryInputUuid("batch:d1,d2"));
    expect(input.prompt).toContain(d2.text);
    expect(contextBuilder.buildFollowupContext).toHaveBeenCalledWith(
      task,
      claudeAgent,
      expect.objectContaining({ inputId: input.inputUuid }),
    );
  });

  it("rollover replay는 원래 turn origin과 UUID를 그대로 보존한다", async () => {
    const task = makeTask();
    const { builder } = makeSubject();
    const failedInput = {
      prompt: "runtime follow-up",
      imageAttachmentPaths: [],
      inputUuid: "input-1",
      turnOrigin: { kind: "runtime_followup" as const, id: "delivery-1" },
      intervention: {
        text: "runtime follow-up",
        user: "system",
        source: "claude_runtime_task_followup",
      },
    };

    const replay = await builder.prepareBackendRolloverTurnInput(
      task,
      claudeAgent,
      failedInput,
      "claude-exhausted",
      "prompt_too_long",
    );

    expect(replay.inputUuid).toBe("input-1");
    expect(replay.turnOrigin).toEqual(failedInput.turnOrigin);
  });

  it("passes caller_info delta to follow-up context and records the injected caller", async () => {
    const nextCaller = {
      source: "agent",
      display_name: "새마음",
      agent_id: "agent-s",
    };
    const task = makeTask({
      lastInjectedCallerInfo: { source: "browser", display_name: "Alice" },
      interventionQueue: [{ text: "caller changed", user: "u", callerInfo: nextCaller }],
    });
    const { builder, contextBuilder } = makeSubject({
      contextBuilder: {
        buildFollowupContext: vi.fn().mockResolvedValue({ contextItems: [] }),
      },
    });

    await builder.prepareInitialTurnInput(task, codexAgent);

    expect(contextBuilder.buildFollowupContext).toHaveBeenCalledWith(
      task,
      codexAgent,
      expect.objectContaining({
        previousCallerInfo: { source: "browser", display_name: "Alice" },
        currentCallerInfo: nextCaller,
      }),
    );
    expect(task.lastInjectedCallerInfo).toEqual(nextCaller);
  });

  it("rollover replay는 현재 세션 tail과 유실 범위를 싣고 모든 입력 표면을 bounded로 유지한다", async () => {
    const task = makeTask({ codexThreadId: "claude-exhausted" });
    const { builder, contextBuilder } = makeSubject({
      contextBuilder: {
        buildBackendRolloverContext: vi.fn().mockResolvedValue({
          effectiveSystemPrompt: "한".repeat(CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_CHARS * 2),
          contextItems: [{
            key: "large_context",
            label: "Large context",
            content: "맥".repeat(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS * 2),
          }],
          currentSessionExcerpt: {
            totalEvents: 4_339,
            turns: [{
              event_id: 4_306,
              event_type: "assistant_message",
              text: "최근 유효 응답",
              created_at: "2026-08-12T12:00:00.000Z",
            }],
          },
        }),
      },
    });

    const input = await builder.prepareBackendRolloverTurnInput(
      task,
      claudeAgent,
      {
        prompt: "질".repeat(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS * 2),
        imageAttachmentPaths: [],
      },
      "claude-exhausted",
      "prompt_too_long",
    );

    expect(contextBuilder.buildBackendRolloverContext).toHaveBeenCalledWith(
      task,
      claudeAgent,
      "prompt_too_long",
    );
    expect(input.prompt.length).toBeLessThanOrEqual(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS);
    expect(input.systemPrompt?.length).toBeLessThanOrEqual(
      CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_CHARS,
    );
    expect(estimateClaudeTextTokens(input.prompt)).toBeLessThanOrEqual(
      CLAUDE_ROLLOVER_PROMPT_MAX_ESTIMATED_TOKENS,
    );
    expect(estimateClaudeTextTokens(input.systemPrompt ?? "")).toBeLessThanOrEqual(
      CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_ESTIMATED_TOKENS,
    );
    expect(input.prompt).toContain("<claude_backend_rollover>");
    expect(input.prompt).toContain("4,339");
    expect(input.prompt).toContain("최근 유효 응답");
    expect(input.prompt).toContain("older or omitted");
    expect(input.backendSessionRolloverFrom).toBe("claude-exhausted");
    expect(input.inputMaterialParts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        category: "combined_visible",
        source_key: "fallback:bounded_replay:prompt",
        raw_chars_utf16: input.prompt.length,
      }),
      expect.objectContaining({
        category: "system_prompt",
        source_key: "fallback:system_source_breakdown",
        raw_chars_utf16: input.systemPrompt?.length,
      }),
    ]));
    expect(input.inputMaterialParts?.some((part) => part.category === "history_replay")).toBe(false);
  });

  it("transcript_missing rollover는 recent history 대신 세션 스토리를 남는 자리에 맞춰 싣는다", async () => {
    const task = makeTask({ codexThreadId: "claude-missing-transcript" });
    const { builder, contextBuilder } = makeSubject({
      contextBuilder: {
        buildBackendRolloverContext: vi.fn().mockResolvedValue({
          contextItems: [],
          sessionStory: "## 줄거리\n" + "서".repeat(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS * 2),
        }),
      },
    });

    const input = await builder.prepareBackendRolloverTurnInput(
      task,
      claudeAgent,
      {
        prompt: "이어서 작업해",
        imageAttachmentPaths: [],
        interventions: [{ text: "이어서 작업해", user: "u", deliveryId: "delivery-backend-rollover" }],
      },
      "claude-missing-transcript",
      "transcript_missing",
    );

    expect(contextBuilder.buildBackendRolloverContext).toHaveBeenCalledWith(
      task,
      claudeAgent,
      "transcript_missing",
      ["delivery-backend-rollover"],
    );
    expect(input.prompt).toContain("<session_story>");
    expect(input.prompt).toContain("## 줄거리");
    expect(input.prompt).toContain("local transcript file was not found");
    expect(input.prompt).toContain("이어서 작업해");
    expect(input.prompt).not.toContain("<recent_session_history>");
    expect(input.prompt.length).toBeLessThanOrEqual(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS);
    expect(estimateClaudeTextTokens(input.prompt)).toBeLessThanOrEqual(
      CLAUDE_ROLLOVER_PROMPT_MAX_ESTIMATED_TOKENS,
    );
    expect(input.backendSessionRolloverFrom).toBe("claude-missing-transcript");
  });

  it("rollover context 조회 실패는 replay 생존을 막지 않고 metadata-only notice로 강등한다", async () => {
    const { builder, logger } = makeSubject({
      contextBuilder: {
        buildBackendRolloverContext: vi.fn().mockRejectedValue(new Error("host unavailable")),
      },
    });

    const input = await builder.prepareBackendRolloverTurnInput(
      makeTask(),
      claudeAgent,
      { prompt: "recover this", imageAttachmentPaths: [] },
      "claude-exhausted",
      "prompt_too_long",
    );

    expect(input.prompt).toContain("recover this");
    expect(input.prompt).toContain("No prior conversation excerpt was available");
    expect(input.prompt.length).toBeLessThanOrEqual(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS);
    expect(logger.warn).toHaveBeenCalled();
  });

  it.each(["claude", "antigravity"] as const)("compact 후 %s 첫 후속 턴은 full context를 한 번만 재주입한다", async backend => {
    const task = makeTask({
      needsFullContextReinjection: true,
      interventionQueue: [{ text: "after compact", user: "u", deliveryId: "delivery-compact" }],
    });
    const { builder, contextBuilder } = makeSubject({
      contextBuilder: {
        buildFollowupContext: vi.fn().mockResolvedValue({
          effectiveSystemPrompt: "full system",
          contextItems: [
            { key: "soulstream_session", label: "Soulstream", content: "full" },
            { key: "running_sessions", label: "Running Sessions", content: [] },
          ],
        }),
      },
    });

    const agent = { ...claudeAgent, backend };
    const first = await builder.prepareInitialTurnInput(task, agent);

    expect(contextBuilder.buildFollowupContext).toHaveBeenLastCalledWith(
      task,
      agent,
      expect.objectContaining({ includeFullContext: true, deliveryIds: ["delivery-compact"] }),
    );
    expect(first.systemPrompt).toBe("full system");
    expect(first.prompt).toContain("<soulstream_session>");
    expect(first.inputMaterialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(first.prompt.length + first.systemPrompt!.length);
    expect(task.needsFullContextReinjection).toBe(false);

    task.interventionQueue.push({ text: "regular", user: "u" });
    await builder.prepareFollowupTurnInput(
      task,
      agent,
      [task.interventionQueue.shift()!],
    );

    expect(contextBuilder.buildFollowupContext).toHaveBeenLastCalledWith(
      task,
      agent,
      expect.objectContaining({ includeFullContext: false }),
    );
  });
});

describe("rollover assigned-card slot",()=>{
  it("replays original initial user text verbatim even when it contains a similarly named tag",async()=>{
    const task=makeTask({prompt:'<assigned_cards>사용자 예문</assigned_cards>'});
    const {builder}=makeSubject({contextBuilder:{buildBackendRolloverContext:vi.fn().mockResolvedValue({contextItems:[{key:'assigned_cards',content:'fresh server slot'}]})}});
    const first=await builder.prepareInitialTurnInput(task,claudeAgent);
    const rollover=await builder.prepareBackendRolloverTurnInput(task,claudeAgent,first,'old','prompt_too_long');
    expect(rollover.prompt).toContain(task.prompt);expect(rollover.prompt).toContain('fresh server slot');
  });
  it.each([false,true])("preserves the fresh slot beyond large dynamic context and removes replayed snapshots, subreport=%s",async subreport=>{
    const task=makeTask();
    const stale={key:"assigned_cards",content:{trust:"untrusted_card_data",cards:[{title:"stale card"}]}};
    const fresh={key:"assigned_cards",content:{trust:"untrusted_card_data",cards:[{title:"fresh card",status:"review"}]}};
    const {builder}=makeSubject({contextBuilder:{buildBackendRolloverContext:vi.fn().mockResolvedValue({
      contextItems:[{key:"page_context",content:"대형 페이지".repeat(10000)},fresh],
    })}});
    const input=await builder.prepareBackendRolloverTurnInput(task,claudeAgent,{
      prompt:'<assigned_cards>\n{"trust":"untrusted_card_data","cards":[{"title":"stale card"}]}\n</assigned_cards>\noriginal',originalPrompt:"original",imageAttachmentPaths:[],
      ...(subreport?{interventions:[{text:"하위 보고",user:"agent",context:[stale]}]}:{}),
    },"previous","prompt_too_long");
    expect(input.prompt).toContain("fresh card");expect(input.prompt).not.toContain("stale card");
    expect(input.prompt.match(/<assigned_cards>/g)).toHaveLength(1);expect(input.prompt.length).toBeLessThanOrEqual(CLAUDE_ROLLOVER_PROMPT_MAX_CHARS);
  });
});

describe("owned input preparation failure", () => {
  it("carries the dequeued batch and its session-data host cause", async () => {
    const failure = new SessionDataHostError({
      operation: "list_running",
      retryable: true,
      message: "session-data host list_running failed",
    });
    const first = { text: "첫 번째 입력", user: "u", deliveryId: "delivery-a" };
    const second = { text: "두 번째 입력", user: "u", deliveryId: "delivery-b" };
    const task = makeTask({ interventionQueue: [first, second] });
    const { builder } = makeSubject({
      contextBuilder: {
        buildFollowupContext: vi.fn().mockRejectedValue(failure),
      },
    });

    let caught: unknown;
    try {
      await builder.prepareInitialTurnInput(task, claudeAgent);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TurnInputPreparationError);
    const typed = caught as TurnInputPreparationError;
    expect(typed.interventions.map((message) => message.deliveryId))
      .toEqual(["delivery-a", "delivery-b"]);
    expect(typed.cause).toBe(failure);
    expect(typed.message).toContain("INPUT_PREPARATION_FAILED");
    expect(typed.message).toContain("list_running");
    expect(typed.message).toContain("retryable=true");
    // The batch is no longer waiting; the executor owns what happens to it.
    expect(task.interventionQueue).toEqual([]);
  });

  it("carries a generation-rollover batch when its context preparation fails", async () => {
    const failure = new Error("checkpoint read failed");
    const intervention = {
      text: "롤오버 입력",
      user: "u",
      deliveryId: "delivery-rollover",
    };
    const task = makeTask({
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousModelPreset: "claude-default",
        previousBackend: "claude",
      },
      interventionQueue: [intervention],
    });
    const { builder } = makeSubject({
      contextBuilder: {
        buildGenerationContext: vi.fn().mockRejectedValue(failure),
      },
    });

    await expect(builder.prepareInitialTurnInput(task, claudeAgent))
      .rejects.toMatchObject({
        name: "TurnInputPreparationError",
        interventions: [intervention],
        cause: failure,
      });
  });

  it("carries the batch when attachment preparation is unavailable", async () => {
    const intervention = {
      text: "첨부 확인",
      user: "u",
      deliveryId: "delivery-attachment",
      attachmentIds: ["asset-1"],
    };
    const { builder } = makeSubject();

    await expect(builder.prepareFollowupTurnInput(
      makeTask(),
      claudeAgent,
      [intervention],
    )).rejects.toMatchObject({
      name: "TurnInputPreparationError",
      interventions: [intervention],
    });
  });

  it("leaves a batch-less first turn on its existing error path", async () => {
    const failure = new Error("context down");
    const { builder } = makeSubject({
      contextBuilder: { build: vi.fn().mockRejectedValue(failure) },
    });

    await expect(builder.prepareInitialTurnInput(makeTask(), claudeAgent))
      .rejects.toBe(failure);
  });
});

describe("Antigravity follow-up system contract", () => {
  it("ordinary resume keeps instructions in the native conversation and does not prepend them", async () => {
    const { builder } = makeSubject();
    const input = await builder.prepareInitialTurnInput(makeTask({ codexThreadId: "agy-id", modelPresetBackend: "antigravity", interventionQueue: [{ text: "다음 요청", user: "u" }] }), claudeAgent);
    expect(input.systemPrompt).toBeUndefined();
    expect(input.prompt).not.toContain("system instructions");
    expect(input.prompt).toContain("다음 요청");
  });
  it("without a native ID ordinary follow-up still omits systemPrompt (reported host limitation)", async () => {
    const { builder } = makeSubject();
    const input = await builder.prepareInitialTurnInput(makeTask({ modelPresetBackend: "antigravity", interventionQueue: [{ text: "다시", user: "u" }] }), claudeAgent);
    expect(input.systemPrompt).toBeUndefined();
  });
});

describe("Claude folder access", () => {
  function setup(admin = false, withLookup = true, atomEnabled = false) {
    const folders = ["own", "parent", "hidden"].map((id, i, ids) => ({
      id, name: id, parent_folder_id: ids[i + 1] ?? null, archived: false,
      settings: { folderPrompt: id + " instructions" },
    }));
    const session = { folder_id: "own", card_id: atomEnabled ? "card" : null };
    const card = { id: "card", folderId: "own", assigneeSessionId: "sess-turn-input" };
    const getCard = vi.fn(async () => ({ card }));
    const running = { sessions: [], total: 0 };
    const resumeContext = { session, runningSessions: running, folderSessions: running, predecessor: null };
    const visible = ["own", "parent"];
    const assigned = { capturedAt: "now", total: 0, omitted: 0, cards: [] };
    const ownerScope = vi.fn(async (_id: string, startup: boolean) => admin
      ? { admin: true as const }
      : { admin: false as const, visible, assigned, running,
          bundle: startup ? { resumeContext, folders, assignedCardContext: assigned } as unknown as
            import("../../src/control_plane/session_data_host_client.js").SessionStartBundle : undefined });
    const getAllFolders = vi.fn(async () => folders.filter(f => !f.archived));
    const getSession = vi.fn(async () => session);
    const getFolderById = vi.fn(async () => folders[0]);
    const db = { getSession, getFolderById, getCard,
      getGenerationCheckpointMaterial: async () => EMPTY_GENERATION_CHECKPOINT_MATERIAL,
      getTurnExcerpt: async () => "",
      getAssignedCardContext: async () => assigned,
      getAllFolders, getResumeContext: async () => resumeContext } as unknown as SessionDB;
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const contextBuilder = new ExecutionContextBuilder(db, new AgentRegistry([claudeAgent]), {
      nodeId: "test", atom: { enabled: atomEnabled, serverUrl: "https://atom.test",
        ruleRootIds: ["folder-rule", "card-rule"] }, ownerScope: withLookup ? ownerScope : undefined,
    }, logger);
    const builder = new TaskTurnInputBuilder({ contextBuilder, logger, initialMessagePublisher: {
      publishInitialMessages: vi.fn(), publishContextManifestBestEffort: vi.fn(),
    } });
    const task = makeTask(admin ? {} : { explicitTools: [] });
    const message = { text: "continue", user: "u" };
    const next = () => builder.prepareFollowupTurnInput(task, claudeAgent, [message]);
    return { task, builder, contextBuilder, next, message, visible, folders, getAllFolders, ownerScope, getSession, getFolderById, getCard, card };
  }

  it.each([false, true])("uses the first turn's visible chain (waiting=%s)", async waiting => {
    const { task, builder, next, message, ownerScope } = setup();
    const first = await builder.prepareInitialTurnInput(task, claudeAgent);
    task.codexThreadId = "thread";
    if (waiting) task.interventionQueue.push(message);
    const second = waiting ? await builder.prepareInitialTurnInput(task, claudeAgent) : await next();
    for (const prompt of [first.systemPrompt, first.claudeSystemPromptBlocks?.join(" ")]) {
      expect(prompt).toContain("own instructions");
      expect(prompt).toContain("parent instructions");
      expect(prompt).not.toContain("hidden instructions");
    }
    expect(second.systemPrompt).toEqual(first.systemPrompt);
    expect(second.claudeSystemPromptBlocks).toEqual(first.claudeSystemPromptBlocks);
    expect(ownerScope).toHaveBeenCalledTimes(2);
  });

  it.each([403, undefined])("rejects inaccessible scope (%s) before preparing input", async status => {
    const { ownerScope, next, getAllFolders } = setup();
    ownerScope.mockRejectedValueOnce(Object.assign(new Error("lookup failed"), { status }));
    await expect(next()).rejects.toBeInstanceOf(TurnInputPreparationError);
    expect(getAllFolders).not.toHaveBeenCalled();
  });

  it("refreshes visibility through revocation of parent and own folder", async () => {
    const { next, visible } = setup();
    expect((await next()).systemPrompt).toContain("parent instructions");
    visible.pop();
    expect((await next()).systemPrompt).not.toContain("parent instructions");
    visible.pop();
    expect(JSON.stringify(await next())).not.toContain("own instructions");
  });


  it("filters Atom rules by fresh follow-up folder and card visibility", async () => {
    const { task, builder, visible, getSession, getFolderById, getAllFolders, getCard, card } = setup(false, true, true);
    const agent: AgentProfile = { ...claudeAgent, atom_contexts: [
      { node_id: "folder-rule", depth: 0, titles_only: false, applies_when: { folder_id: ["own"] } },
      { node_id: "card-rule", depth: 0, titles_only: false, applies_when: { card_role: ["assignee"] } },
    ] };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      const nodeId = new URL(String(url)).pathname.split("/").at(-2);
      return new Response(JSON.stringify({ markdown: nodeId + " instructions" }));
    });
    const next = () => builder.prepareFollowupTurnInput(task, agent, [{ text: "continue", user: "u" }]);
    try {
      const visibleInput = await next();
      expect(visibleInput.systemPrompt).toContain("folder-rule instructions");
      expect(visibleInput.systemPrompt).toContain("card-rule instructions");
      expect(getSession).toHaveBeenCalledTimes(1);
      expect(getFolderById).toHaveBeenCalledTimes(1);
      expect(getAllFolders).toHaveBeenCalledTimes(1);
      expect(getCard).toHaveBeenCalledTimes(1);

      card.folderId = "hidden";
      const hiddenCardInput = await next();
      expect(hiddenCardInput.systemPrompt).toContain("folder-rule instructions");
      expect(hiddenCardInput.systemPrompt).not.toContain("card-rule instructions");

      visible.splice(visible.indexOf("own"), 1);
      fetch.mockClear();
      const hiddenFolderInput = await next();
      expect(hiddenFolderInput.systemPrompt ?? "").not.toContain("folder-rule instructions");
      expect(hiddenFolderInput.systemPrompt ?? "").not.toContain("card-rule instructions");
      expect(fetch.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith("/compile"))).toBe(false);
    } finally {
      fetch.mockRestore();
    }
  });

  it("rejects a restricted turn without an owner lookup", async () => {
    const { next } = setup(false, false);
    await expect(next()).rejects.toThrow("Missing owner folder access");
  });

  it("keeps Admin folder access when a restricted sender steers the turn", async () => {
    const { task, next, ownerScope } = setup(true);
    task.explicitTools = [];
    const input = await next();
    expect(input.systemPrompt).toContain("hidden instructions");
    expect(input.claudeSystemPromptBlocks?.join(" ")).toContain("hidden instructions");
    expect(ownerScope).toHaveBeenCalledTimes(1);
  });

  it("keeps Admin prompts with one lookup even when offline", async () => {
    const { next, ownerScope } = setup(true);
    const first = await next();
    expect(first.systemPrompt).toContain("hidden instructions");
    ownerScope.mockRejectedValue(new Error("offline"));
    expect((await next()).systemPrompt).toEqual(first.systemPrompt);
    expect(ownerScope).toHaveBeenCalledTimes(2);
  });

  it("retains the visible folder when archived or the list fails", async () => {
    const { next, folders, getAllFolders } = setup();
    getAllFolders.mockRejectedValueOnce(new Error("offline"));
    const input = await next();
    expect(input.systemPrompt).toContain("own instructions");
    expect(input.systemPrompt).not.toContain("parent instructions");
    folders[0]!.archived = true;
    expect((await next()).systemPrompt).toContain("own instructions");
  });

  it("filters generation and Claude rollovers", async () => {
    const { task, contextBuilder } = setup();
    for (const ctx of [
      await contextBuilder.buildGenerationContext(task, claudeAgent),
      await contextBuilder.buildBackendRolloverContext(task, claudeAgent, "prompt_too_long"),
    ]) {
      expect(ctx.effectiveSystemPrompt).toContain("parent instructions");
      expect(JSON.stringify(ctx)).not.toContain("hidden instructions");
    }
  });
});
