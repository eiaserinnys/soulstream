import { describe, expect, it, vi } from "vitest";

import type { TaskCreationHook } from "../../src/task/task_creation_hook.js";
import {
  makeTaskCreationHarness as makeHarness,
  silentLogger,
} from "./task_creation_harness.js";

describe("TaskCreation", () => {
  it.each(["en", "ko"] as const)("initializes reply language from caller %s", async language => {
    const h = makeHarness();
    const task = await h.creation.createTask({ agentSessionId: `language-${language}`, prompt: "hello", callerInfo: { source: "browser", language } });
    expect(task.replyLanguage).toBe(language);
  });
  it("persists the selected preset backend at creation", async () => {
    const h = makeHarness();
    const task = await h.creation.createTask({
      agentSessionId: "sess-backend", prompt: "hello", modelPresetBackend: "antigravity",
    });
    const entry = { type: "model_backend", value: { backend: "antigravity" } };
    expect(task.recordedModelBackend).toBe("antigravity");
    expect(task.metadata).toContainEqual(entry);
    expect(h.appendMetadata).toHaveBeenCalledWith("sess-backend", entry, { waitForAck: true });
  });
  it("exposes creation effects that settle after session placement", async () => {
    const h = makeHarness();
    let placementStarted!: () => void;
    const placementStartedPromise = new Promise<void>((resolve) => {
      placementStarted = resolve;
    });
    let finishPlacement!: () => void;
    const placement = new Promise<void>((resolve) => {
      finishPlacement = resolve;
    });
    h.moveSessionToFolder.mockImplementation(async () => {
      placementStarted();
      await placement;
      return {} as never;
    });

    const task = await h.creation.createTask({
      agentSessionId: "sess-placement-effects",
      prompt: "wait for placement",
      profileId: "codex-default",
      folderId: "folder-1",
    });
    const creationEffects = task.creationEffects;
    expect(creationEffects).toBeInstanceOf(Promise);
    if (!creationEffects) throw new Error("creation effects promise was not attached");

    await placementStartedPromise;
    let settled = false;
    void creationEffects.then(() => { settled = true; });
    expect(settled).toBe(false);

    finishPlacement();
    await creationEffects;
    expect(settled).toBe(true);
  });

  it("persists binding intent before remember and defers reconciliation before projection", async () => {
    const order: string[] = [];
    const taskCreationHook: TaskCreationHook = {
      persistCreationIntent: vi.fn(async () => {
        order.push("intent");
      }),
      afterSessionRegistered: vi.fn(async ({ task, params }) => {
        order.push("hook");
        expect(task.agentSessionId).toBe("sess-hook-order");
        expect(params.prompt).toBe("hook prompt");
      }),
    };
    const h = makeHarness({ taskCreationHook });
    h.registerSession.mockImplementation(async () => {
      order.push("register");
    });
    h.appendMetadata.mockImplementation(async () => {
      order.push("metadata");
      return 1;
    });
    h.moveSessionToFolder.mockImplementation(async () => {
      order.push("folder");
      return {} as never;
    });
    h.emitSessionCreated.mockImplementation(async () => {
      order.push("created");
    });

    const task = await h.creation.createTask({
      agentSessionId: "sess-hook-order",
      prompt: "hook prompt",
      profileId: "codex-default",
      callerInfo: { source: "browser" },
      folderId: "folder-1",
    });

    expect(order.slice(0, 3)).toEqual(["register", "metadata", "intent"]);
    await h.creation.waitForDeferredEffects(task.agentSessionId);
    expect(order).toEqual(["register", "metadata", "intent", "hook", "folder", "created"]);
  });

  it("always records an effort decision on the created row", async () => {
    // Creating a session is itself the decision. NULL is reserved for rows that
    // predate the feature; writing it here would later hand a brand new Codex
    // session the legacy xhigh instead of the preset default.
    const h = makeHarness();
    await h.creation.createTask({
      agentSessionId: "sess-auto",
      prompt: "no effort given",
      profileId: "codex-default",
      folderId: "folder-1",
    });
    expect(h.registerSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess-auto", reasoningEffort: "auto" }),
      "register_session:sess-auto",
    );

    await h.creation.createTask({
      agentSessionId: "sess-low",
      prompt: "explicit",
      profileId: "codex-default",
      folderId: "folder-1",
      reasoningEffort: "low",
    });
    expect(h.registerSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess-low", reasoningEffort: "low" }),
      "register_session:sess-low",
    );
  });

  it("applies the central register response to the runtime task before broadcast", async () => {
    const h = makeHarness();
    h.registerSession.mockResolvedValueOnce({
      reviewRequired: true,
      reviewState: "not_required",
      reviewDecision: "central_policy",
      policyVersion: 8,
    });

    const task = await h.creation.createTask({
      agentSessionId: "sess-central-review",
      prompt: "external request",
      callerInfo: { source: "external-llm", display_name: "External LLM" },
      folderId: "folder-1",
    });

    expect(h.registerSession).toHaveBeenCalledWith(
      expect.objectContaining({
        callerInfo: { source: "external-llm", display_name: "External LLM" },
        // Provisional compatibility value is false; the host result wins.
        reviewRequired: false,
      }),
      "register_session:sess-central-review",
    );
    expect(task.reviewRequired).toBe(true);
    await h.creation.waitForDeferredEffects(task.agentSessionId);
    expect(h.emitSessionCreated).toHaveBeenCalledWith(
      expect.objectContaining({ reviewRequired: true }),
      "folder-1",
    );
  });

  it("isolates binding hook failures and preserves session creation", async () => {
    const logger = {
      warn: vi.fn(),
      child: () => logger,
    } as unknown as typeof silentLogger;
    const hookError = new Error("binding unavailable");
    const h = makeHarness({
      logger,
      taskCreationHook: {
        afterSessionRegistered: vi.fn().mockRejectedValue(hookError),
      },
    });

    const task = await h.creation.createTask({
      agentSessionId: "sess-hook-failure",
      prompt: "still starts",
      profileId: "codex-default",
      folderId: "folder-1",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.tasks.get(task.agentSessionId)).toBe(task);
    expect(h.moveSessionToFolder).toHaveBeenCalled();
    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.emitSessionCreated).toHaveBeenCalledWith(task, "folder-1");
    expect(task.creationWarnings).toEqual([{
      code: "PAGE_BINDING_PENDING",
      message: "The session was created, but page binding status could not be confirmed. Check the page before retrying.",
    }]);
    expect(logger.warn).toHaveBeenCalledWith(
      { err: hookError, sessionId: "sess-hook-failure" },
      "deferred post-registration task creation hook failed",
    );
  });

  it("creates the runtime task, registers the session, persists caller metadata, and broadcasts after folder assignment", async () => {
    const h = makeHarness();

    const task = await h.creation.createTask({
      agentSessionId: "sess-1",
      prompt: "hello",
      profileId: "codex-default",
      sessionType: "llm",
      callerInfo: { source: "slack", display_name: "Alice" },
      folderId: "folder-42",
      reasoningEffort: "high",
      allowedTools: ["Read"],
      disallowedTools: ["Bash"],
      useMcp: false,
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(task).toMatchObject({
      agentSessionId: "sess-1",
      prompt: "hello",
      status: "initializing",
      reviewRequired: true,
      reviewState: "not_required",
      profileId: "codex-default",
      sessionType: "llm",
      reasoningEffort: "high",
      allowedTools: ["Read"],
      disallowedTools: ["Bash"],
      useMcp: false,
      metadata: [
        {
          type: "caller_info",
          value: { source: "slack", display_name: "Alice" },
        },
      ],
      lastEventId: 0,
      lastReadEventId: 0,
      interventionQueue: [],
    });
    expect(h.tasks.get("sess-1")).toBe(task);

    expect(h.registerSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-1",
        nodeId: "node-1",
        agentId: "codex-default",
        claudeSessionId: null,
        sessionType: "llm",
        prompt: "hello",
        status: "initializing",
        callerSessionId: null,
        reviewRequired: true,
        reviewState: "not_required",
      }),
      "register_session:sess-1",
    );
    expect(h.appendMetadata).toHaveBeenCalledWith("sess-1", {
      type: "caller_info",
      value: { source: "slack", display_name: "Alice" },
    }, { waitForAck: true });
    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.moveSessionToFolder).toHaveBeenCalledWith("sess-1", "folder-42");
    expect(h.getFolderById).not.toHaveBeenCalled();
    expect(h.emitCatalogUpdated).toHaveBeenCalledWith(
      [],
      { "sess-1": { folderId: "folder-42", displayName: null } },
      {},
    );
    expect(h.emitSessionCreated).toHaveBeenCalledWith(task, "folder-42");

    expect(h.appendMetadata.mock.invocationCallOrder[0]!).toBeLessThan(
      h.emitSessionCreated.mock.invocationCallOrder[0]!,
    );
    expect(h.emitCatalogUpdated.mock.invocationCallOrder[0]!).toBeLessThan(
      h.emitSessionCreated.mock.invocationCallOrder[0]!,
    );
  });

  it("persists the declared model preset fallback order before execution starts", async () => {
    const h = makeHarness();
    const order: string[] = [];
    h.appendMetadata.mockImplementation(async () => {
      order.push("metadata");
      return 1;
    });
    h.emitSessionCreated.mockImplementation(async () => {
      order.push("created");
    });

    const task = await h.creation.createTask({
      agentSessionId: "sess-fallbacks",
      prompt: "hello",
      profileId: "codex-default",
      folderId: "folder-1",
      initialModelPreset: "gemini-4-argon",
      modelPresetFallbacks: ["claude-sigma", "codex-6.1-quebec", "claude-sigma"],
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    const entry = {
      type: "model_preset_fallbacks",
      value: {
        initial_model_preset: "gemini-4-argon",
        model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
      },
    };
    expect(task.metadata).toContainEqual(entry);
    expect(h.appendMetadata).toHaveBeenCalledWith("sess-fallbacks", entry, { waitForAck: true });
    expect(order).toEqual(["metadata", "created"]);
  });

  it("omits the fallback metadata when no declared order is given", async () => {
    const h = makeHarness();

    const task = await h.creation.createTask({
      agentSessionId: "sess-no-fallbacks",
      prompt: "hello",
      profileId: "codex-default",
      folderId: "folder-1",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.appendMetadata).not.toHaveBeenCalledWith(
      "sess-no-fallbacks",
      expect.objectContaining({ type: "model_preset_fallbacks" }),
      expect.anything(),
    );
    expect((task.metadata ?? []).some((entry) => entry.type === "model_preset_fallbacks"))
      .toBe(false);
  });

  it("keeps fire-and-forget caller provenance, metadata, and task placement", async () => {
    const h = makeHarness();

    const task = await h.creation.createTask({
      agentSessionId: "sess-fire-and-forget",
      prompt: "independent task work",
      profileId: "agent-q_codex",
      callerSessionId: "sess-coordinator",
      callerInfo: {
        source: "agent",
        agent_node: "node-1",
        agent_id: "coordinator",
        display_name: "Coordinator",
      },
      notifyCompletion: false,
      folderId: "rb-1",
      cardId: "card-1",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(task).toMatchObject({
      callerSessionId: "sess-coordinator",
      notifyCompletion: false,
      callerInfo: expect.objectContaining({
        source: "agent",
        agent_id: "coordinator",
      }),
    });
    expect(h.registerSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-fire-and-forget",
        callerSessionId: "sess-coordinator",
        notifyCompletion: false,
      }),
      "register_session:sess-fire-and-forget",
    );
    expect(h.appendMetadata).toHaveBeenCalledWith("sess-fire-and-forget", {
      type: "caller_info",
      value: expect.objectContaining({
        source: "agent",
        agent_id: "coordinator",
      }),
    }, { waitForAck: true });
    expect(h.moveSessionToFolder).toHaveBeenCalledWith("sess-fire-and-forget", "rb-1");
  });

  it("uses the session type default folder when no folderId is provided", async () => {
    const h = makeHarness();
    h.getFolderById.mockResolvedValueOnce({
      id: "llm",
      name: "사용자가 바꾼 LLM 폴더 이름",
      sort_order: 1,
      settings: {},
      parent_folder_id: null,
    });

    const task = await h.creation.createTask({
      agentSessionId: "sess-default",
      prompt: "p",
      profileId: "codex-default",
      sessionType: "llm",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.getFolderById).toHaveBeenCalledWith("llm");
    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.moveSessionToFolder).toHaveBeenCalledWith("sess-default", "llm");
    expect(h.emitSessionCreated).toHaveBeenCalledWith(task, "llm");
  });

  it("assigns an explicitly selected folder before catalog broadcast", async () => {
    const h = makeHarness();
    h.getBoardItemsByFolder.mockResolvedValueOnce([
      {
        id: "session:existing-target",
        folderId: "folder-42",
        itemType: "session",
        itemId: "existing-target",
        x: 0,
        y: 160,
        metadata: {},
      },
    ]);

    const task = await h.creation.createTask({
      agentSessionId: "sess-folder-immediate",
      prompt: "folder workflow",
      profileId: "codex-default",
      folderId: "folder-42",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.getBoardItemsByFolder).not.toHaveBeenCalled();
    expect(h.moveSessionToFolder).toHaveBeenCalledWith("sess-folder-immediate", "folder-42");
    expect(h.moveSessionToFolder.mock.invocationCallOrder[0]!).toBeLessThan(
      h.emitCatalogUpdated.mock.invocationCallOrder[0]!,
    );
    expect(h.moveSessionToFolder.mock.invocationCallOrder[0]!).toBeLessThan(
      h.emitSessionCreated.mock.invocationCallOrder[0]!,
    );
  });

  it("continues without folder assignment when the default folder is missing", async () => {
    const h = makeHarness();
    h.getFolderById.mockResolvedValueOnce(null);

    const task = await h.creation.createTask({
      agentSessionId: "sess-no-folder",
      prompt: "p",
      profileId: "codex-default",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.moveSessionToFolder).not.toHaveBeenCalled();
    expect(h.emitCatalogUpdated).not.toHaveBeenCalled();
    expect(h.emitSessionCreated).toHaveBeenCalledWith(task, null);
    expect(h.tasks.get("sess-no-folder")).toBe(task);
  });

  it("places delegated sessions in the inherited folder before catalog broadcast", async () => {
    const h = makeHarness();
    h.getBoardItemsByFolder.mockResolvedValueOnce(
      [
        {
          id: "markdown:doc-1",
          folderId: "rb-1",
          itemType: "markdown",
          itemId: "doc-1",
          x: 0,
          y: 160,
          metadata: {},
        },
      ],
    );

    const task = await h.creation.createTask({
      agentSessionId: "sess-task",
      prompt: "task workflow",
      profileId: "agent-q_codex",
      sessionType: "llm",
      folderId: "rb-1",
      cardId: "card-1",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.getBoardItemsByFolder).not.toHaveBeenCalled();
    expect(h.getBoardItems).not.toHaveBeenCalled();
    expect(h.moveSessionToFolder).toHaveBeenCalledWith("sess-task", "rb-1");
    expect(h.moveSessionToFolder.mock.invocationCallOrder[0]!).toBeLessThan(
      h.getAllFolders.mock.invocationCallOrder[0]!,
    );
    expect(h.emitCatalogUpdated.mock.invocationCallOrder[0]!).toBeLessThan(
      h.emitSessionCreated.mock.invocationCallOrder[0]!,
    );
    expect(h.emitSessionCreated).toHaveBeenCalledWith(task, "rb-1");
  });

  it("assigns an existing delegated session without reading board positions", async () => {
    const h = makeHarness();
    h.getBoardItemsByFolder.mockResolvedValueOnce(
      [{
        id: "session:sess-task",
        folderId: "rb-1",
        itemType: "session",
        itemId: "sess-task",
        x: 840,
        y: 480,
        metadata: {},
      }],
    );

    const task = await h.creation.createTask({
      agentSessionId: "sess-task",
      prompt: "task workflow",
      profileId: "agent-q_codex",
      sessionType: "llm",
      folderId: "rb-1",
      cardId: "card-1",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.moveSessionToFolder).toHaveBeenCalledWith("sess-task", "rb-1");
  });

  it("logs target folder and leaves assignment unchanged when atomic placement fails", async () => {
    const logger = {
      warn: vi.fn(),
      child: () => logger,
    } as unknown as typeof silentLogger;
    const h = makeHarness({ logger });
    h.moveSessionToFolder.mockRejectedValueOnce(new Error("host proxy 401"));

    const task = await h.creation.createTask({
      agentSessionId: "sess-task-fallback",
      prompt: "task workflow",
      profileId: "agent-q_codex",
      sessionType: "llm",
      folderId: "rb-1",
      cardId: "card-1",
    });
    await h.creation.waitForDeferredEffects(task.agentSessionId);

    expect(h.assignSessionToFolder).not.toHaveBeenCalled();
    expect(h.emitSessionCreated).toHaveBeenCalledWith(task, null);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.any(Error),
        sessionId: "sess-task-fallback",
        assignedFolderId: null,
        targetFolderId: "rb-1",
      }),
      "session folder assignment failed",
    );
  });

  it("isolates atomic placement, catalog, and session_created broadcast failures after DB registration", async () => {
    const h = makeHarness();
    h.moveSessionToFolder.mockRejectedValueOnce(new Error("folder failed"));
    h.emitCatalogUpdated.mockRejectedValueOnce(new Error("catalog failed"));
    h.emitSessionCreated.mockRejectedValueOnce(new Error("ws closed"));

    const first = await h.creation.createTask({
      agentSessionId: "sess-folder-fail",
      prompt: "p",
      profileId: "codex-default",
      folderId: "folder-1",
    });
    const second = await h.creation.createTask({
      agentSessionId: "sess-catalog-fail",
      prompt: "p",
      profileId: "codex-default",
      folderId: "folder-2",
    });
    const third = await h.creation.createTask({
      agentSessionId: "sess-session-created-fail",
      prompt: "p",
      profileId: "codex-default",
      folderId: "folder-3",
    });
    await Promise.all([
      h.creation.waitForDeferredEffects(first.agentSessionId),
      h.creation.waitForDeferredEffects(second.agentSessionId),
      h.creation.waitForDeferredEffects(third.agentSessionId),
    ]);

    expect(first.agentSessionId).toBe("sess-folder-fail");
    expect(second.agentSessionId).toBe("sess-catalog-fail");
    expect(third.agentSessionId).toBe("sess-session-created-fail");
    expect(h.tasks.has("sess-folder-fail")).toBe(true);
    expect(h.tasks.has("sess-catalog-fail")).toBe(true);
    expect(h.tasks.has("sess-session-created-fail")).toBe(true);
  });

  it("rejects duplicates before DB registration and does not remember register failures", async () => {
    const h = makeHarness();
    await h.creation.createTask({
      agentSessionId: "sess-dup",
      prompt: "p",
      profileId: "codex-default",
    });

    await expect(
      h.creation.createTask({
        agentSessionId: "sess-dup",
        prompt: "again",
        profileId: "codex-default",
      }),
    ).rejects.toThrow("Task already exists: sess-dup");
    expect(h.registerSession).toHaveBeenCalledTimes(1);

    h.registerSession.mockRejectedValueOnce(new Error("PK violation"));
    await expect(
      h.creation.createTask({
        agentSessionId: "sess-register-fail",
        prompt: "p",
        profileId: "codex-default",
      }),
    ).rejects.toThrow("PK violation");
    expect(h.tasks.has("sess-register-fail")).toBe(false);
  });
});
