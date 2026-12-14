import { describe, expect, it, vi } from "vitest";

import {
  createApp,
  type SessionHistoryProvider,
} from "../src/index.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig();
const AFTER_CURSOR = "2026-10-01T00:22:00.000Z,26";

type TimelineWindow = { around: number } | { after: string };
type ProviderPage = [unknown[], string | null] | [unknown[], string | null, string | null];

function createHarness(
  readTimeline: ((
    sessionId: string,
    before: string | null,
    limit: number,
    eventTypes?: readonly string[],
    debugKinds?: readonly string[],
    window?: TimelineWindow,
  ) => Promise<ProviderPage | null>) ,
) {
  const readTimelineMock = vi.fn(readTimeline);
  const provider = { readTimeline: readTimelineMock } as unknown as SessionHistoryProvider;
  const app = createApp({
    config,
    sessionHistoryRoutes: { provider, closeAfterHistorySync: true },
  });
  return { app, readTimeline: readTimelineMock };
}

describe("session timeline anchor query", () => {
  it("returns 404 SESSION_EVENT_NOT_FOUND when the around anchor is missing", async () => {
    const { app, readTimeline } = createHarness(async () => null);

    const response = await app.inject({
      method: "GET",
      url: "/api/sessions/sess-1/timeline?around=42",
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: "SESSION_EVENT_NOT_FOUND" } });
    expect(readTimeline).toHaveBeenCalledWith(
      "sess-1",
      null,
      50,
      undefined,
      undefined,
      { around: 42 },
    );
    await app.close();
  });

  it("rejects invalid around and after values and conflicting parameters", async () => {
    const { app, readTimeline } = createHarness(async () => [[], null]);

    for (const url of [
      "/api/sessions/sess-1/timeline?around=abc",
      "/api/sessions/sess-1/timeline?around=0",
      "/api/sessions/sess-1/timeline?around=1.5",
      "/api/sessions/sess-1/timeline?after=not-a-cursor",
      "/api/sessions/sess-1/timeline?after=2026-10-01T00:22:00.000Z",
      "/api/sessions/sess-1/timeline?after=2026-10-01T00:22:00.000Z,id",
      `/api/sessions/sess-1/timeline?around=42&before=${encodeURIComponent(AFTER_CURSOR)}`,
      `/api/sessions/sess-1/timeline?around=42&after=${encodeURIComponent(AFTER_CURSOR)}`,
      `/api/sessions/sess-1/timeline?before=${encodeURIComponent(AFTER_CURSOR)}&after=${encodeURIComponent(AFTER_CURSOR)}`,
    ]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: "INVALID_QUERY" } });
    }
    expect(readTimeline).not.toHaveBeenCalled();
    await app.close();
  });

  it("passes around and after to the provider and only window responses carry newer_cursor", async () => {
    const { app, readTimeline } = createHarness(async (_sessionId, _before, _limit, _eventTypes, _debugKinds, window) => {
      if (window !== undefined && "around" in window) {
        return [[{ id: 7 }], "before-cursor", "after-cursor"];
      }
      if (window !== undefined && "after" in window) {
        return [[{ id: 9 }], null, null];
      }
      return [[{ id: 1 }], null];
    });

    const legacy = await app.inject({ method: "GET", url: "/api/sessions/sess-1/timeline" });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).toEqual({ messages: [{ id: 1 }], next_cursor: null });
    expect(readTimeline).toHaveBeenCalledWith("sess-1", null, 50);

    const around = await app.inject({
      method: "GET",
      url: "/api/sessions/sess-1/timeline?around=7&limit=10",
    });
    expect(around.statusCode).toBe(200);
    expect(around.json()).toEqual({
      messages: [{ id: 7 }],
      next_cursor: "before-cursor",
      newer_cursor: "after-cursor",
    });
    expect(readTimeline).toHaveBeenLastCalledWith(
      "sess-1",
      null,
      10,
      undefined,
      undefined,
      { around: 7 },
    );

    const after = await app.inject({
      method: "GET",
      url: `/api/sessions/sess-1/timeline?after=${encodeURIComponent(AFTER_CURSOR)}`,
    });
    expect(after.statusCode).toBe(200);
    expect(after.json()).toEqual({
      messages: [{ id: 9 }],
      next_cursor: null,
      newer_cursor: null,
    });
    expect(readTimeline).toHaveBeenLastCalledWith(
      "sess-1",
      null,
      50,
      undefined,
      undefined,
      { after: AFTER_CURSOR },
    );

    await app.close();
  });
});
