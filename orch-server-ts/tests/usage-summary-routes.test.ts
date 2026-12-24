import { describe, expect, it, vi } from "vitest";

import {
  createApp,
  resolveProductionRouteAuthRequirement,
  usageSummaryRouteAuthRequirements,
} from "../src/index.js";
import type { UsageSummarySnapshot } from "../src/usage/usage_summary_service.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig();

describe("usage summary route", () => {
  it("is additive and disabled until explicitly registered", async () => {
    const app = createApp({ config });
    expect(await app.inject({ method: "GET", url: "/api/usage/summary" }))
      .toMatchObject({ statusCode: 404 });
    await app.close();
  });

  it("returns the cached widget contract", async () => {
    const summary: UsageSummarySnapshot = {
      generatedAt: "2026-07-20T10:00:01.000Z",
      collectedAt: "2026-07-20T10:00:00.000Z",
      nodes: [{
        nodeId: "node-m",
        fetchedAt: "2026-07-20T10:00:00.000Z",
        stale: false,
        staleSince: null,
        providers: { claude: null, codex: null, antigravity: null, opencode_go: null },
      }],
    };
    const service = { getSummary: vi.fn(() => summary), collectOnce: vi.fn(async () => undefined) };
    const app = createApp({ config, usageSummaryRoutes: { service } });

    const response = await app.inject({ method: "GET", url: "/api/usage/summary" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(summary);
    expect(service.getSummary).toHaveBeenCalledOnce();
    expect(usageSummaryRouteAuthRequirements).toEqual({
      "GET /api/usage/summary": true,
      "GET /api/usage/stream": true,
      "POST /api/usage/refresh": true,
    });
    await app.close();
  });

  it("refreshes by collecting once and returns the new summary", async () => {
    const before: UsageSummarySnapshot = {
      generatedAt: "2026-11-07T01:00:00.000Z",
      collectedAt: null,
      nodes: [],
    };
    const after: UsageSummarySnapshot = {
      generatedAt: "2026-11-07T01:00:05.000Z",
      collectedAt: "2026-11-07T01:00:05.000Z",
      nodes: [],
    };
    let summary = before;
    const service = {
      getSummary: vi.fn(() => summary),
      collectOnce: vi.fn(async () => { summary = after; }),
    };
    const app = createApp({ config, usageSummaryRoutes: { service } });

    const response = await app.inject({ method: "POST", url: "/api/usage/refresh" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(after);
    expect(service.collectOnce).toHaveBeenCalledOnce();
    expect(resolveProductionRouteAuthRequirement({
      method: "POST",
      routeUrl: "/api/usage/refresh",
    })).toBe(true);
    await app.close();
  });

  it("streams the current usage snapshot as an authenticated usage_summary event", async () => {
    const summary: UsageSummarySnapshot = {
      generatedAt: "2026-10-28T04:00:00.000Z",
      collectedAt: "2026-10-28T04:00:00.000Z",
      nodes: [{
        nodeId: "pool-node",
        fetchedAt: "2026-10-28T04:00:00.000Z",
        stale: false,
        staleSince: null,
        providers: {
          claude: {
            status: "auto",
            weeklyRemainingPercent: null,
            weeklyResetAt: null,
            shortRemainingPercent: null,
            shortResetAt: null,
            quotas: [],
            stale: false,
            fetchedAt: "2026-10-28T04:00:00.000Z",
            mode: "pool",
            accounts: [],
            pool: null,
            scoped_pools: {},
          },
          codex: null,
          antigravity: null,
          opencode_go: null,
        },
      }],
    };
    const service = {
      getSummary: vi.fn(() => summary),
      collectOnce: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
    };
    const app = createApp({ config, usageSummaryRoutes: { service, replayOnlyForTests: true } });

    const response = await app.inject({ method: "GET", url: "/api/usage/stream" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(response.body).toContain("event: usage_summary");
    expect(response.body).toContain('"type":"usage_summary"');
    expect(response.body).toContain('"scoped_pools":{}');
    expect(service.getSummary).toHaveBeenCalledOnce();
    expect(usageSummaryRouteAuthRequirements).toEqual({
      "GET /api/usage/summary": true,
      "GET /api/usage/stream": true,
      "POST /api/usage/refresh": true,
    });
    await app.close();
  });
});

it("does not send cached usage on access lookup failure", async () => {
  const service = { getSummary: vi.fn(), collectOnce: vi.fn() };
  const viewer = async () => { throw new Error("Access lookup failed"); };
  const app = createApp({ config, usageSummaryRoutes: { service, viewer } });
  for (const url of ["/api/usage/summary", "/api/usage/stream"]) {
    expect((await app.inject(url)).statusCode).toBe(500);
  }
  expect(service.getSummary).not.toHaveBeenCalled();
  await app.close();
});
