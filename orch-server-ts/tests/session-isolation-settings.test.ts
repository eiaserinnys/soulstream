import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import { registerSessionIsolationRoutes } from "../src/admin/session_isolation_routes.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { SessionIsolationSettings } from "../src/settings/session_isolation_settings.js";

type Row = { value: unknown; version: number };

function database() {
  const state: { row?: Row } = {};
  const sql = Object.assign(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("SELECT value, version")) return state.row ? [{ ...state.row }] : [];
    if (query.includes("INSERT")) {
      if (state.row) return [];
      state.row = { value: args[1], version: 1 };
      return [{ ...state.row }];
    }
    if (query.includes("UPDATE")) {
      if (!state.row || state.row.version !== args[3]) return [];
      state.row = { value: args[0], version: state.row.version + 1 };
      return [{ ...state.row }];
    }
    throw new Error(query);
  }, { json: (value: unknown) => value });
  return sql as never;
}

function roots(name: string) {
  return {
    additionalSensitiveRoots: [`/tmp/${name}/secret`, `/tmp/${name}/scratch`],
    writableSensitiveRoots: [`/tmp/${name}/scratch`],
    readOnlyReexposedPaths: [`/tmp/${name}/secret/logs`],
  };
}

const document = {
  ...roots("common"),
  nodes: { "node-a": roots("a"), "node-b": roots("b") },
  localMcp: [
    { serverId: "server-a", nodeId: "node-a", port: 4901, envExports: [{ name: "SERVER_A_URL", source: "origin" }] },
    { serverId: "server-b", nodeId: "node-b", port: 4902, envExports: [] },
  ],
  excludedMcpServerNames: ["server-excluded"],
};

async function setup() {
  const sql = database();
  const service = new SessionIsolationSettings(async () => sql, vi.fn());
  await service.start();
  const app = Fastify();
  registerProductionAuthGuard(app, {
    resolveTokenAccess: async () => ({ ok: true }),
    nodeCredentials: {
      resolve: (token) => token === "node-a" ? { credential_id: "credential-a", node_id: "node-a", company_pc: false } : null,
      onRevoked: () => () => {},
    },
  });
  registerSessionIsolationRoutes(app, {
    service,
    currentEmail: () => "admin@example.com",
    isAdminEmail: () => true,
  });
  const put = (value: unknown, expectedVersion: number) => app.inject({
    method: "PUT", url: "/api/admin/settings/session-isolation",
    headers: { authorization: "Bearer service" }, payload: { value, expectedVersion },
  });
  const runtime = () => app.inject({
    url: "/api/session-isolation/runtime",
    headers: { authorization: "Bearer node-a", "x-soulstream-node-id": "node-b" },
  });
  return { app, service, put, runtime };
}

describe("central session isolation settings", () => {
  it("gives a node credential only the common lists and its own node entries", async () => {
    const f = await setup();
    expect((await f.put(document, 0)).statusCode).toBe(200);

    const response = await f.runtime();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      version: 1,
      value: {
        ...roots("common"),
        node: roots("a"),
        localMcp: [document.localMcp[0]],
        excludedMcpServerNames: ["server-excluded"],
      },
    });
    expect(response.body).not.toContain("/tmp/b/");
    expect(response.body).not.toContain("server-b");
    f.service.close();
    await f.app.close();
  });

  it("rejects a stale version with 409 and a malformed document with 422", async () => {
    const f = await setup();
    expect((await f.put(document, 0)).statusCode).toBe(200);
    expect((await f.put(document, 1)).json()).toMatchObject({ version: 2 });

    expect((await f.put(document, 1)).statusCode).toBe(409);
    for (const malformed of [
      { ...document, additionalSensitiveRoots: ["relative/path"] },
      { ...document, writableSensitiveRoots: ["/tmp/not-sensitive"] },
      { ...document, localMcp: [{ serverId: "server-a", nodeId: "node-a", port: 0 }] },
      { ...document, excludedMcpServerNames: undefined },
    ]) {
      expect((await f.put(malformed, 2)).statusCode).toBe(422);
    }
    expect((await f.runtime()).json()).toMatchObject({ version: 2 });
    f.service.close();
    await f.app.close();
  });

  it("tells a missing document apart from an empty one", async () => {
    const f = await setup();

    expect((await f.runtime()).json()).toEqual({ value: null, version: 0 });

    const empty = {
      additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
      nodes: {}, localMcp: [], excludedMcpServerNames: [],
    };
    expect((await f.put(empty, 0)).statusCode).toBe(200);
    expect((await f.runtime()).json()).toMatchObject({ version: 1, value: { localMcp: [] } });
    f.service.close();
    await f.app.close();
  });
});
