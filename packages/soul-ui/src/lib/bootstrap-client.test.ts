import { afterEach, describe, expect, it, vi } from "vitest";

import {
  consumeBootstrapSection,
  fetchBootstrap,
  getCachedBootstrap,
  resetBootstrapCacheForTests,
} from "./bootstrap-client";

const payload = {
  auth: { config: { authEnabled: true, devModeEnabled: false }, status: { authenticated: true, user: null } },
  minCacheSchemaVersion: 1,
  folders: { folders: [] },
};

afterEach(() => {
  resetBootstrapCacheForTests();
  vi.unstubAllGlobals();
});

describe("fetchBootstrap", () => {
  it("shares one request between concurrent callers and hands a section out once", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal("fetch", fetch);

    const [first, second] = await Promise.all([fetchBootstrap(), fetchBootstrap()]);
    await fetchBootstrap();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(first).toEqual(payload);
    expect(second).toBe(first);
    expect(getCachedBootstrap()).toBe(first);
    expect(consumeBootstrapSection("folders")).toEqual({ folders: [] });
    expect(consumeBootstrapSection("folders")).toBeNull();
  });

  it.each([
    ["a server without the route", async () => new Response("{}", { status: 404 })],
    ["a network failure", async () => { throw new Error("offline"); }],
    ["an unrelated JSON body", async () => new Response(JSON.stringify({ cards: [] }), { status: 200 })],
  ])("falls back to null on %s", async (_label, respond) => {
    vi.stubGlobal("fetch", vi.fn(respond));

    await expect(fetchBootstrap()).resolves.toBeNull();
    expect(getCachedBootstrap()).toBeNull();
    expect(consumeBootstrapSection("folders")).toBeNull();
  });
});
