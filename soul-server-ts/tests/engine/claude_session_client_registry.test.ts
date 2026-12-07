import { describe, expect, it, vi } from "vitest";

import type {
  ClaudeClient,
  ClaudeRunOptions,
} from "../../src/engine/claude_adapter.js";
import { ClaudeSessionClientRegistry } from "../../src/engine/claude_session_client_registry.js";
import type { ClaudeClientEvent } from "../../src/engine/claude_client_event.js";

describe("ClaudeSessionClientRegistry", () => {
  it("reuses one client per session and closes it only on explicit removal", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const createClient = vi.fn(
      (): ClaudeClient => ({
        async *runPersistent(
          _options: ClaudeRunOptions,
          _signal: AbortSignal,
        ): AsyncIterable<ClaudeClientEvent> {},
        close,
      }),
    );
    const registry = new ClaudeSessionClientRegistry(
      createClient,
      { idleTtlMs: 300_000, maxEntries: 16 },
    );

    expect(registry.acquire("session-1")).toBe(registry.acquire("session-1"));
    expect(registry.acquire("session-2")).not.toBe(registry.acquire("session-1"));
    expect(createClient).toHaveBeenCalledTimes(2);
    expect(registry.size()).toBe(2);

    await registry.close("session-1");
    expect(close).toHaveBeenCalledTimes(1);
    expect(registry.size()).toBe(1);

    await registry.shutdown();
    expect(close).toHaveBeenCalledTimes(2);
    expect(registry.size()).toBe(0);
  });

  it("reclaims a released idle Query after TTL but retains background work until terminal", async () => {
    vi.useFakeTimers();
    try {
      const close = vi.fn().mockResolvedValue(undefined);
      const activity: NonNullable<ReturnType<NonNullable<ClaudeClient["persistentRuntimeActivity"]>>> = {
        foregroundPhase: "drain",
        queryLifecycle: "open" as const,
        backgroundTaskCount: 1,
        pendingInputRequestCount: 0,
      };
      const client: ClaudeClient = {
        async *runPersistent() {},
        close,
        persistentRuntimeActivity: () => activity,
      };
      const registry = new ClaudeSessionClientRegistry(
        () => client,
        { idleTtlMs: 1_000, maxEntries: 4 },
      );

      registry.acquire("session-bg");
      registry.release("session-bg");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(registry.has("session-bg")).toBe(true);
      expect(close).not.toHaveBeenCalled();

      activity.foregroundPhase = "idle";
      activity.backgroundTaskCount = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(registry.has("session-bg")).toBe(false);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("enforces the registry cap without evicting attached or background sessions", async () => {
    const closes = new Map<string, ReturnType<typeof vi.fn>>();
    const activities = new Map<string, {
      foregroundPhase: "idle";
      queryLifecycle: "open";
      backgroundTaskCount: number;
      pendingInputRequestCount: number;
    }>();
    const registry = new ClaudeSessionClientRegistry(
      (sessionId): ClaudeClient => {
        const close = vi.fn().mockResolvedValue(undefined);
        closes.set(sessionId, close);
        const activity = {
          foregroundPhase: "idle" as const,
          queryLifecycle: "open" as const,
          backgroundTaskCount: 0,
          pendingInputRequestCount: 0,
        };
        activities.set(sessionId, activity);
        return {
          async *runPersistent() {},
          close,
          persistentRuntimeActivity: () => activity,
        };
      },
      { idleTtlMs: 60_000, maxEntries: 1 },
    );

    registry.acquire("session-1");
    expect(() => registry.acquire("session-2")).toThrow("capacity");

    registry.release("session-1");
    registry.acquire("session-2");
    await vi.waitFor(() => expect(closes.get("session-1")).toHaveBeenCalledTimes(1));
    expect(registry.has("session-1")).toBe(false);
    expect(registry.has("session-2")).toBe(true);

    registry.release("session-2");
    activities.get("session-2")!.backgroundTaskCount = 1;
    expect(() => registry.acquire("session-3")).toThrow("capacity");
    await registry.shutdown();
  });

  it("keeps background and AskUserQuestion controls reachable after foreground release", async () => {
    const sendControlFrame = vi.fn().mockReturnValue(true);
    const backgroundClaudeRuntimeTasks = vi.fn().mockResolvedValue({ status: "ok" });
    const stopClaudeRuntimeTask = vi.fn().mockResolvedValue({ status: "ok" });
    const registry = new ClaudeSessionClientRegistry(
      (): ClaudeClient => ({
        async *runPersistent() {},
        sendControlFrame,
        backgroundClaudeRuntimeTasks,
        stopClaudeRuntimeTask,
        persistentRuntimeActivity: () => ({
          foregroundPhase: "idle",
          queryLifecycle: "open",
          backgroundTaskCount: 1,
          pendingInputRequestCount: 1,
        }),
      }),
      { idleTtlMs: 60_000, maxEntries: 4 },
    );

    registry.acquire("session-controls");
    registry.release("session-controls");

    await expect(registry.deliverInputResponse(
      "session-controls",
      "ask-1",
      { answer: "yes" },
    )).resolves.toEqual({ status: "delivered" });
    await expect(registry.backgroundClaudeRuntimeTasks(
      "session-controls",
      "tool-1",
    )).resolves.toEqual({ status: "ok" });
    await expect(registry.stopClaudeRuntimeTask(
      "session-controls",
      "bg-1",
    )).resolves.toEqual({ status: "ok" });

    expect(sendControlFrame).toHaveBeenCalledWith(expect.objectContaining({
      channel: "control",
      kind: "input_response",
      correlationId: "ask-1",
      answers: { answer: "yes" },
    }));
    expect(backgroundClaudeRuntimeTasks).toHaveBeenCalledWith("tool-1");
    expect(stopClaudeRuntimeTask).toHaveBeenCalledWith("bg-1");
    await registry.shutdown();
  });

  it("owns bind-window controls as soon as the session slot is reserved", async () => {
    const sendControlFrame = vi.fn().mockReturnValue(true);
    const backgroundClaudeRuntimeTasks = vi.fn().mockResolvedValue({ status: "ok" });
    const stopClaudeRuntimeTask = vi.fn().mockResolvedValue({ status: "ok" });
    const registry = new ClaudeSessionClientRegistry(
      (): ClaudeClient => ({
        async *runPersistent() {},
        sendControlFrame,
        backgroundClaudeRuntimeTasks,
        stopClaudeRuntimeTask,
      }),
      { idleTtlMs: 60_000, maxEntries: 4, bindTimeoutMs: 1_000 },
    );

    expect(registry.reserve("session-bind")).toBe(true);
    const input = registry.deliverInputResponse(
      "session-bind",
      "ask-bind",
      { answer: "yes" },
    );
    const background = registry.backgroundClaudeRuntimeTasks(
      "session-bind",
      "tool-bind",
    );
    const stop = registry.stopClaudeRuntimeTask("session-bind", "task-bind");

    registry.acquire("session-bind");
    await expect(input).resolves.toEqual({ status: "delivered" });
    await expect(background).resolves.toEqual({ status: "ok" });
    await expect(stop).resolves.toEqual({ status: "ok" });
    expect(sendControlFrame).toHaveBeenCalledWith(expect.objectContaining({
      channel: "control",
      kind: "input_response",
      correlationId: "ask-bind",
      answers: { answer: "yes" },
    }));
    expect(backgroundClaudeRuntimeTasks).toHaveBeenCalledWith("tool-bind");
    expect(stopClaudeRuntimeTask).toHaveBeenCalledWith("task-bind");
    await registry.shutdown();
  });

  it("reclaims an abandoned reservation after the bind window", async () => {
    vi.useFakeTimers();
    try {
      const registry = new ClaudeSessionClientRegistry(
        (): ClaudeClient => ({ async *runPersistent() {} }),
        {
          idleTtlMs: 1_000,
          maxEntries: 1,
          bindTimeoutMs: 10,
        },
      );
      expect(registry.reserve("abandoned")).toBe(true);
      expect(registry.size()).toBe(1);

      await vi.advanceTimersByTimeAsync(10);

      expect(registry.has("abandoned")).toBe(false);
      expect(registry.reserve("replacement")).toBe(true);
      await registry.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an unbound reservation for twenty seconds by default", async () => {
    vi.useFakeTimers();
    try {
      const registry = new ClaudeSessionClientRegistry(
        () => ({ async *runPersistent() {} }),
        { idleTtlMs: 60_000, maxEntries: 4 },
      );

      registry.reserve("slow-input-preparation");
      await vi.advanceTimersByTimeAsync(19_999);
      expect(registry.has("slow-input-preparation")).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(registry.has("slow-input-preparation")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["close", "ttl", "capacity"] as const)(
    "waits for the previous child exit before same-session reentry after %s",
    async (retirement) => {
      vi.useFakeTimers();
      try {
        let finishPreviousChild!: () => void;
        const previousChildExit = new Promise<void>((resolve) => {
          finishPreviousChild = resolve;
        });
        const spawnCounts = new Map<string, number>();
        const clientsBySession = new Map<string, ClaudeClient[]>();
        const registry = new ClaudeSessionClientRegistry(
          (sessionId): ClaudeClient => {
            const sessionClients = clientsBySession.get(sessionId) ?? [];
            clientsBySession.set(sessionId, sessionClients);
            const isPreviousSessionClient = sessionId === "session-a" && sessionClients.length === 0;
            const client: ClaudeClient = {
              async *runPersistent() {
                spawnCounts.set(sessionId, (spawnCounts.get(sessionId) ?? 0) + 1);
              },
              close: async () => {
                if (isPreviousSessionClient) await previousChildExit;
              },
              persistentRuntimeActivity: () => null,
            };
            sessionClients.push(client);
            return client;
          },
          { idleTtlMs: 1_000, maxEntries: retirement === "capacity" ? 2 : 4 },
        );

        const run = (client: ClaudeClient) => client.runPersistent(
          { prompt: "run", workspaceDir: "/tmp/claude-registry" },
          new AbortController().signal,
        )[Symbol.asyncIterator]().next();
        await run(registry.acquire("session-a"));
        registry.release("session-a");

        let retirementFinished: Promise<unknown> | undefined;
        if (retirement === "close") {
          retirementFinished = registry.close("session-a");
        } else if (retirement === "ttl") {
          await vi.advanceTimersByTimeAsync(1_000);
        } else {
          registry.acquire("session-b");
          registry.release("session-b");
          registry.acquire("session-c");
          registry.release("session-c");
          registry.release("session-b");
          // Reclaim another idle slot. The retired session-a close is still waiting.
          registry.acquire("session-d");
          registry.release("session-d");
        }

        const replacement = registry.acquire("session-a");
        const replacementRun = run(replacement);
        await Promise.resolve();
        expect(spawnCounts.get("session-a")).toBe(1);

        finishPreviousChild();
        await Promise.all([replacementRun, retirementFinished]);
        expect(spawnCounts.get("session-a")).toBe(2);
        await registry.shutdown();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("forwards the fallback run options through the fenced compact proxy", async () => {
    let finishPreviousChild!: () => void;
    const previousChildExit = new Promise<void>((resolve) => {
      finishPreviousChild = resolve;
    });
    const compact = vi.fn().mockResolvedValue(undefined);
    const clients: ClaudeClient[] = [];
    const registry = new ClaudeSessionClientRegistry(
      (): ClaudeClient => {
        const isPreviousClient = clients.length === 0;
        const client: ClaudeClient = {
          async *runPersistent() {},
          compact,
          close: async () => {
            if (isPreviousClient) await previousChildExit;
          },
        };
        clients.push(client);
        return client;
      },
      { idleTtlMs: 1_000, maxEntries: 4 },
    );

    registry.acquire("session-a");
    registry.release("session-a");
    const retirement = registry.close("session-a");
    const replacement = registry.acquire("session-a");
    const fallback: ClaudeRunOptions = {
      prompt: "queued turn",
      workspaceDir: "/tmp/claude-registry",
    };

    const compacting = replacement.compact!("session-a", fallback);
    await Promise.resolve();
    expect(compact).not.toHaveBeenCalled();

    finishPreviousChild();
    await Promise.all([compacting, retirement]);
    expect(compact).toHaveBeenCalledWith("session-a", fallback);
    await registry.shutdown();
  });

  it("does not evict an idle entry while runtime signals are waiting in the hook pump", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const activity = {
      foregroundPhase: "idle" as const,
      queryLifecycle: "open" as const,
      backgroundTaskCount: 0,
      pendingInputRequestCount: 0,
      pendingRuntimeSignalCount: 1,
    };
    const registry = new ClaudeSessionClientRegistry(
      (): ClaudeClient => ({
        async *runPersistent() {},
        close,
        persistentRuntimeActivity: () => activity,
      }),
      { idleTtlMs: 60_000, maxEntries: 1 },
    );

    registry.acquire("session-signals");
    registry.release("session-signals");
    expect(() => registry.acquire("session-next")).toThrow("capacity");
    expect(close).not.toHaveBeenCalled();

    activity.pendingRuntimeSignalCount = 0;
    registry.acquire("session-next");
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith("registry_capacity"));
    await registry.shutdown();
  });
});
