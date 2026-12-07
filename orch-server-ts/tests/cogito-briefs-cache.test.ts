import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerCogitoRoutes } from "../src/cogito/cogito_routes.js";
import { createLiveCogitoRouteProviders } from "../src/runtime/live_cogito_route_provider.js";

const apps: ReturnType<typeof Fastify>[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function harness() {
  const node = (nodeId: string) => ({
    nodeId, host: "127.0.0.1", port: 1, capabilities: { reflect_brief: true },
  });
  const sendPendingCommand = vi.fn(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    return { type: "reflect_brief", brief: { ok: true } };
  });
  const { cogitoRoutes } = createLiveCogitoRouteProviders({
    registry: {
      listConnectedNodes: () => [node("node-a"), node("node-b")],
      getConnectedNode: (nodeId: string) => node(nodeId),
      createCommand: () => ({}),
    } as never,
    bridge: { sendPendingCommand } as never,
    searchProvider: {} as never,
  });
  const app = Fastify();
  apps.push(app);
  registerCogitoRoutes(app, cogitoRoutes);
  const read = async (query = "") => {
    const response = await app.inject({ method: "GET", url: `/cogito/briefs${query}` });
    expect(response.statusCode).toBe(200);
    return response.json();
  };
  return { sendPendingCommand, read };
}

describe("/cogito/briefs cache", () => {
  it("coalesces concurrent reads into one reflect_brief per node", async () => {
    const { sendPendingCommand, read } = harness();

    const [first, second, third] = await Promise.all([read(), read(), read()]);

    expect(sendPendingCommand).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("reuses the result for 30 seconds and collects again after it expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const { sendPendingCommand, read } = harness();

    await read();
    vi.setSystemTime(new Date("2026-01-01T00:00:29.000Z"));
    await read();
    expect(sendPendingCommand).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date("2026-01-01T00:00:31.000Z"));
    await read();
    expect(sendPendingCommand).toHaveBeenCalledTimes(4);
  });

  it("collects again on an explicit refresh", async () => {
    const { sendPendingCommand, read } = harness();

    await read();
    await read("?refresh=1");

    expect(sendPendingCommand).toHaveBeenCalledTimes(4);
  });
});
