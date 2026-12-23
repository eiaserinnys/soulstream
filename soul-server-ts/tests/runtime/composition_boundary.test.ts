import { once } from "node:events";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import { composeTaskRuntime } from "../../src/runtime/task_runtime_composition.js";
import { composeWorkerRuntime } from "../../src/runtime/worker_composition.js";
import { parseEnv } from "../../src/config.js";
import type { SessionDB } from "../../src/db/session_db.js";
import type { Task } from "../../src/task/task_models.js";
import type { TaskManager } from "../../src/task/task_manager.js";
import { TransientEventLogAggregator } from
  "../../src/task/transient_event_log_aggregator.js";

const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url));

function source(relativePath: string): string {
  return readFileSync(`${sourceRoot}${relativePath}`, "utf8");
}

describe("worker composition boundary", () => {
  it("exports explicit worker and task composition roots", () => {
    expect(composeWorkerRuntime).toBeTypeOf("function");
    expect(composeTaskRuntime).toBeTypeOf("function");
  });

  it("keeps process lifecycle in main and dependency construction in composition modules", () => {
    const main = source("main.ts");
    const workerComposition = source("runtime/worker_composition.ts");
    const taskComposition = source("runtime/task_runtime_composition.ts");

    expect(main).toContain("composeWorkerRuntime");
    expect(main).toContain('process.once("SIGTERM"');
    expect(main).not.toMatch(/new (SessionDB|TaskManager|TaskExecutor|TaskService)\b/);
    expect(workerComposition).toMatch(/new (SessionDB|TaskManager|TaskService)\b/);
    expect(taskComposition).toContain("new TaskExecutor");
  });

  it("opens the model catalog store at startup and warns only profiles missing default_preset", () => {
    const main = source("main.ts");

    // One store opened at startup; capabilities are passed so the advertisement
    // can never promise an effort the node's active transport cannot carry.
    expect(main).toContain("openModelCatalogFile({");
    expect(main).toContain(
      "validate: (catalog) => assertCatalogDefaultsDeliverable(catalog, effortCapabilities)",
    );
    expect(main).toContain("parseModelCatalogGroups(");
    expect(main).toContain("Failed to load model catalog");
    expect(main).toContain("if (!profile.default_preset)");
    expect(main).not.toContain("if (profile.default_preset) {");
  });

  it("reuses the task model preset fallback resolver at the upstream boundary", () => {
    const runtimeCommands = source("upstream/task_runtime_commands.ts");

    expect(runtimeCommands).toContain("resolveModelPresetSelection(");
    expect(runtimeCommands).not.toContain("private resolvePreset(");
  });

  it("wires durable page ancestry through the existing orch host client", () => {
    const workerComposition = source("runtime/worker_composition.ts");

    expect(workerComposition).toContain("new HostPageContextRepository");
    expect(workerComposition).toContain("new AncestorPageContextResolver");
    expect(workerComposition).toContain("new DefaultPageContextAssembler");
    expect(workerComposition).not.toContain("NO_PAGE_ANCHOR_CONTEXT_RESOLVER");
  });

  it.each(["unlimited", "limited", "unreachable"] as const)("gate-OFF legacy completion with %s scope", async scope => {
    const requests: Array<{ method: string | undefined; url: string | undefined }> = [];
    const orch = createServer((request, response) => {
      requests.push({ method: request.method, url: request.url });
      if (scope === "unreachable") {
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ scopedCompletion: scope === "limited" }));
    });
    orch.listen(0, "127.0.0.1");
    await once(orch, "listening");
    const address = orch.address();
    if (!address || typeof address === "string") throw new Error("Orchestrator fixture did not bind TCP");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const env = parseEnv({
      SOULSTREAM_NODE_ID: "node-test",
      SOULSTREAM_UPSTREAM_URL: `ws://127.0.0.1:${address.port}/ws/node`,
      EVENT_OUTBOX_DIR: "/tmp/soulstream-event-outbox-test",
      CLAUDE_SESSION_RUNTIME_V2_ENABLED: "false",
    });
    const getSession = vi.fn(async (sessionId: string) => {
      if (sessionId === "child-session") throw new Error("child session lookup failed");
      expect(sessionId).toBe("caller-session");
      return { agent_id: "caller-agent", status: "running" };
    });
    const sessionDeliveries = vi.fn(() => {
      throw new Error("gate-off completion delivery must not create its repository");
    });
    const db = {
      getSession,
      sessionDeliveries,
    } as unknown as SessionDB;
    const addIntervention = vi.fn().mockResolvedValue({
      queued: true,
      queuePosition: 1,
    });
    const getDeliveryConsumptionRecorder = vi.fn();
    const taskManager = {
      addIntervention,
      getDeliveryConsumptionRecorder,
    } as unknown as TaskManager;
    const scheduleService = {
      makeToolHandler: vi.fn(() => vi.fn()),
      touchNodeHeartbeat: vi.fn().mockResolvedValue(undefined),
      repairExpiredClaims: vi.fn().mockResolvedValue([]),
      restoreOrphanSchedulesForLiveNodes: vi.fn().mockResolvedValue([]),
      markOrphanDueSchedules: vi.fn().mockResolvedValue([]),
      claimDueSchedules: vi.fn().mockResolvedValue([]),
      consumeClaimedSchedule: vi.fn(),
      confirmScheduleStillFiring: vi.fn(),
      deferDispatch: vi.fn(),
      finishDispatch: vi.fn(),
      failDispatch: vi.fn(),
    };
    let composition: ReturnType<typeof composeTaskRuntime> | undefined;
    try {
      composition = composeTaskRuntime({
        env,
        db,
        logger: pino({ level: "silent" }),
        agentRegistry: { get: vi.fn(), hasPortrait: () => false } as never,
        taskManager,
        engineFactory: vi.fn() as never,
        modelCatalog: { resolve: vi.fn() } as never,
        contextBuilder: {} as never,
        persistence: {} as never,
        broadcaster: {} as never,
        scheduleService: scheduleService as never,
        orchProxyConfig: {
          baseUrl,
          headers: {},
        },
        transientEventLogAggregator: new TransientEventLogAggregator(
          pino({ level: "silent" }),
        ),
      });

      const notification = composition.completionNotifier.notify({
        agentSessionId: "child-session",
        prompt: "child work",
        status: "completed",
        profileId: "child-agent",
        callerSessionId: "caller-session",
        createdAt: new Date("2026-07-26T00:00:00.000Z"),
        completedAt: new Date("2026-07-26T00:01:00.000Z"),
        lastEventId: 3,
        terminalEventId: 3,
        lastReadEventId: 0,
        lastAssistantText: "finished",
        interventionQueue: [],
      } satisfies Task);

      if (scope === "unreachable") {
        // A missing verdict cannot distinguish an unlimited notice from a scoped one.
        await expect(notification).rejects.toThrow("fetch failed");
      } else {
        await expect(notification).resolves.toBeUndefined();
      }

      expect(requests).toEqual([{
        method: "GET",
        url: "/api/agent-profiles/runtime?turn_session=child-session&completion_revision=3",
      }]);
      expect(env.CLAUDE_SESSION_RUNTIME_V2_ENABLED).toBe(false);
      expect(getSession).toHaveBeenCalledWith("child-session");
      expect(sessionDeliveries).not.toHaveBeenCalled();
      expect(getDeliveryConsumptionRecorder).not.toHaveBeenCalled();
      if (scope === "unlimited") {
        expect(getSession).toHaveBeenCalledWith("caller-session");
        expect(addIntervention).toHaveBeenCalledTimes(1);
        expect(addIntervention.mock.calls[0]![0]).not.toHaveProperty("deliveryId");
      } else {
        expect(getSession).not.toHaveBeenCalledWith("caller-session");
        expect(addIntervention).not.toHaveBeenCalled();
      }
      expect(composition.completionDeliveryRecoveryWorker).toBeUndefined();
    } finally {
      composition?.scheduleDispatcher.stop();
      await new Promise<void>((resolve, reject) => {
        orch.close(error => error ? reject(error) : resolve());
      });
    }
  });

  it("keeps gate-OFF intervention wiring free of feature-only awaits", () => {
    const taskManager = source("task/task_manager.ts");
    const taskExecutor = source("task/task_executor.ts");
    const taskExecutorFinalizer = source("task/task_executor_finalizer.ts");
    const interventionRoute = source("task/task_intervention_route.ts");
    const lifecycleRoute = source("task/task_lifecycle_route.ts");
    const workerComposition = source("runtime/worker_composition.ts");

    expect(taskManager).toMatch(
      /deliveryLedgerGate: deliveryRuntimeV2Enabled\s+\? this\.deliveryLedgerGate\s+: undefined/,
    );
    expect(taskManager).toMatch(
      /sessionNotificationPublisher: deliveryRuntimeV2Enabled\s+\? this\.sessionNotificationPublisher\s+: undefined/,
    );
    expect(taskManager).toMatch(
      /const gatedSessionRuntimeControl = deliveryRuntimeV2Enabled\s+\?\s+sessionRuntimeControl\s+:\s+undefined/,
    );
    expect(interventionRoute).not.toMatch(
      /await this\.deps\.(deliveryLedgerGate|sessionNotificationPublisher)\?\./,
    );
    expect(lifecycleRoute).toContain(
      "if (isUserStopConverged(task))",
    );
    expect(lifecycleRoute).not.toMatch(
      /await this\.deps\.closeSessionRuntime\?\./,
    );
    expect(workerComposition).toMatch(
      /const claudeRuntime = env\.CLAUDE_SESSION_RUNTIME_V2_ENABLED\s+\?\s+await composeClaudeRuntime\(/,
    );
    expect(workerComposition).toMatch(
      /:\s+\{\};\s+const claudeSessionClientRegistry = claudeRuntime\.registry/,
    );
    expect(taskExecutor).toContain(
      "const turnReceipt = this.beginDeliveryTurn(task, currentTurnInterventions);",
    );
    expect(taskExecutor).toContain(
      "await this.observeDeliveryTurn(task, turnReceipt, event);",
    );
    expect(taskExecutor).toContain(
      "await this.settleDeliveryTurn(",
    );
    expect(taskExecutor).toContain(
      "this.releaseDeliveryTurn(task, turnReceipt);",
    );
    expect(taskExecutor).not.toMatch(
      /await turnReceipt\.observe\(/,
    );
    expect(taskExecutor).not.toContain("successfulTurnReceipts");
    expect(taskExecutor).not.toContain("consumeSuccessfulTurnReceipts");
    expect(taskExecutor.match(/await receipt\.consume\(task\)/g)).toHaveLength(1);
    expect(taskExecutorFinalizer).toMatch(
      /persistence\.terminalTransitionApplied\s+&&\s+settleEndedTurnDeliveries/,
    );
  });

  it("starts delivery recovery only after the crash-resume executor is bound", () => {
    const taskComposition = source("runtime/task_runtime_composition.ts");
    const executorIndex = taskComposition.indexOf(
      "taskExecutor = new TaskExecutor(",
    );
    const recoveryIndex = taskComposition.indexOf(
      "completionDeliveryRecoveryWorker?.start();",
    );

    expect(executorIndex).toBeGreaterThan(-1);
    expect(recoveryIndex).toBeGreaterThan(executorIndex);
  });

  it("leaves background ownership to runner recovery and drains queued content after runner scan", () => {
    const workerComposition = source("runtime/worker_composition.ts");
    const claudeComposition = source("runtime/claude_runtime_composition.ts");
    const workerStartup = source("runtime/worker_startup.ts");
    const taskRuntimeIndex = workerComposition.indexOf(
      "taskRuntime = composeTaskRuntime({",
    );
    const backgroundRecoveryIndex = workerComposition.indexOf(
      "await claudeRuntime.startupRecovery?.start();",
    );
    const runnerScanIndex = workerStartup.indexOf("runnerRecovery?.start()");
    const queuedRecoveryIndex = workerStartup.indexOf(
      "claudeRuntimeStartupRecovery.afterRunnerRecovery()",
    );
    const upstreamRegistrationIndex = workerStartup.indexOf(
      "await runtime.upstreamRegistrationReady",
    );

    expect(taskRuntimeIndex).toBeGreaterThan(-1);
    expect(backgroundRecoveryIndex).toBe(-1);
    expect(runnerScanIndex).toBeGreaterThan(-1);
    expect(upstreamRegistrationIndex).toBeGreaterThan(runnerScanIndex);
    expect(queuedRecoveryIndex).toBeGreaterThan(upstreamRegistrationIndex);
    expect(workerComposition).toContain("redeliverStoredDeliveryContent");
    expect(claudeComposition).not.toContain("await startupRecovery.start();");
  });

  it("composes the worker without PostgreSQL bootstrap or maintenance", () => {
    const workerComposition = source("runtime/worker_composition.ts");
    expect(workerComposition).toContain("const db = new SessionDB();");
    expect(workerComposition).not.toContain("preflightPersistentRuntimeSchema");
    expect(workerComposition).not.toContain("ensureStableSessionOrderIndexInBackground");
    expect(workerComposition).not.toContain("env.DATABASE_URL");
    expect(workerComposition).not.toContain("interruptRunningSessionsForNode");
  });

  it("keeps every production module touched by the extraction below 500 lines", () => {
    const files = [
      "main.ts",
      "runtime/worker_composition.ts",
      "runtime/worker_upstream_composition.ts",
      "runtime/task_runtime_composition.ts",
      "context/context_builder.ts",
      "context/persistent_checkpoint_material.ts",
      "context/context_builder_helpers.ts",
      "context/page_context_resolver.ts",
      "context/page_context_repository.ts",
      "context/page_context_assembler.ts",
      "folder/folder_service.ts",
      "task/task_creation.ts",
      "task/task_creation_hook.ts",
      "engine/claude_sdk_client.ts",
      "engine/claude_sdk_options.ts",
      "engine/claude_sdk_event_mapper.ts",
      "engine/claude_sdk_background_membership_mapper.ts",
      "engine/claude_sdk_persistent_session.ts",
      "engine/claude_sdk_persistent_turn_handoff.ts",
      "engine/claude_persistent_background_lifecycle.ts",
      "engine/claude_session_client_registry.ts",
      "engine/claude_session_runtime.ts",
      "task/task_claude_runtime_control_route.ts",
      "task/completion_delivery_coordinator.ts",
      "task/completion_delivery_recovery_worker.ts",
      "task/completion_notifier.ts",
      "task/queued_delivery_transcript_recovery.ts",
      "engine/claude_delivery_transcript_receipt.ts",
    ];

    for (const file of files) {
      const lineCount = source(file).split("\n").length;
      expect(lineCount, `${file} is over 500 lines; split it into modules along a knowledge boundary.`).toBeLessThanOrEqual(500);
    }
  });
});
