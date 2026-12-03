import { describe, expect, it, vi } from "vitest";

import {
  UsageSummaryService,
  type UsageSummaryBridge,
  type UsageSummaryRegistry,
} from "../src/usage/usage_summary_service.js";

const NOW = "2026-07-20T11:00:00.000Z";
const REJECTED_AT = "2026-07-20T10:00:00.000Z";
const BLOCKED_UNTIL = "2026-07-20T13:00:00.000Z";
const LATER_RESET = "2026-07-27T10:00:00.000Z";

type Window = { window: string; resetAt: string; remainingPercent: number };

function limits(quotas: readonly Record<string, unknown>[]) {
  return {
    status: "auto",
    weeklyUsedPercent: 10,
    weeklyResetAt: 1_753_100_000,
    shortUsedPercent: 10,
    shortResetAt: 1_753_000_000,
    quotas,
  };
}

function codex(windows: readonly Window[], observedAt: string) {
  return {
    ...limits(windows.map(({ window, resetAt, remainingPercent }) => ({
      id: `codex:${window}`,
      label: window,
      window,
      model: null,
      remainingPercent,
      resetAt: Date.parse(resetAt) / 1_000,
    }))),
    observedAt,
  };
}

function setup(codexLimits: unknown) {
  const nodes = new Map(["node-a", "node-b"].map((nodeId) => [nodeId, {
    nodeId,
    connectionId: `connection-${nodeId}`,
    connected: true,
    supportedBackends: ["claude", "codex"],
  }]));
  const registry = {
    listConnectedNodes: () => [...nodes.values()],
    getConnectedNode: (nodeId: string) => nodes.get(nodeId),
    createCommand: (nodeId: string, payload: { type: string }) => ({
      fireAndForget: false,
      requestId: `request-${nodeId}`,
      commandType: payload.type,
      message: { ...payload, requestId: `request-${nodeId}` },
      result: Promise.resolve({ type: "provider_usage_result" }),
      createdAtMs: 0,
      expiresAtMs: 0,
      timeoutMs: 0,
    }),
  } as unknown as UsageSummaryRegistry;
  const bridge = {
    sendPendingCommand: vi.fn(async ({ command }: { command: { message: { provider?: string } } }) => {
      const provider = command.message.provider;
      if (provider !== undefined) {
        return { type: "provider_usage_result", success: true, provider, data: provider === "codex" ? codexLimits : limits([]) };
      }
      return {
        type: "provider_usage_result",
        success: true,
        data: { generatedAt: NOW, providers: { claude: limits([]), codex: codexLimits, antigravity: limits([]) } },
      };
    }),
  } as unknown as UsageSummaryBridge;
  const service = new UsageSummaryService({
    registry,
    bridge,
    pollIntervalMs: 300_000,
    sharedAccountGroups: [{ provider: "codex", nodeIds: ["node-a", "node-b"] }],
    now: () => new Date(NOW),
  });
  service.observeProviderExecution({
    nodeId: "node-a",
    eventType: "error",
    payload: {
      type: "error",
      error_code: "codex_usage_limit_exceeded",
      rate_limit_type: "five_hour",
      resets_at: BLOCKED_UNTIL,
    },
    createdAt: REJECTED_AT,
  });
  expect(service.getLimitRejection("node-b", "codex")).not.toBeNull();
  return service;
}

describe("ablation probe: early Codex window reset", () => {
  it("clears the shared account rejection through a single node refresh", async () => {
    const service = setup(codex([{ window: "seven_day", resetAt: LATER_RESET, remainingPercent: 100 }], NOW));

    await service.refreshNode("node-b");

    expect(service.getLimitRejection("node-a", "codex")).toBeNull();
    expect(service.getLimitRejection("node-b", "codex")).toBeNull();
  });

  it("ignores a snapshot observed before the rejection", async () => {
    const service = setup(codex(
      [{ window: "seven_day", resetAt: LATER_RESET, remainingPercent: 100 }],
      "2026-07-20T09:30:00.000Z",
    ));

    await service.collectOnce();

    expect(service.getLimitRejection("node-a", "codex")).not.toBeNull();
  });

  it("keeps the rejection while any window is exhausted", async () => {
    const service = setup(codex([
      { window: "seven_day", resetAt: LATER_RESET, remainingPercent: 100 },
      { window: "five_hour", resetAt: BLOCKED_UNTIL, remainingPercent: 0 },
    ], NOW));

    await service.collectOnce();

    expect(service.getLimitRejection("node-a", "codex")).not.toBeNull();
  });

  it("keeps the rejection when the blocked window is reported again", async () => {
    const service = setup(codex([{ window: "five_hour", resetAt: BLOCKED_UNTIL, remainingPercent: 40 }], NOW));

    await service.collectOnce();

    expect(service.getLimitRejection("node-a", "codex")).not.toBeNull();
  });
});
