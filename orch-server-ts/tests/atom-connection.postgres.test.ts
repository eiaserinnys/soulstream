import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAgentConfigTools } from "../../soul-server-ts/src/mcp/tools/agent_config.js";
import type { McpRuntime } from "../../soul-server-ts/src/mcp/runtime.js";
import { McpConfigService } from "../../soul-server-ts/src/mcp_config_service.js";
import { buildRestrictedSessionEnv } from "../../soul-server-ts/src/runner/session_env.js";
import { buildNodeSnapshot } from "../src/mcp_central/node_snapshot.js";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import fastify from "fastify";
import { expect, it } from "vitest";
import { atomConnectionRequirements, registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

const branchId = "db479380-fe16-484e-bef8-bd55d0025429";
const missingBranchId = "8ae44308-a037-4e72-b4a4-4bfca7a2405f";
const key = "atom_admin_fixture_secret_original";
const newKey = "atom_admin_fixture_secret_replacement";

type Node = { id: string; parent_node_id: string | null; title: string; has_children: boolean | 0 | 1 };
const rootNode = { id: branchId, parent_node_id: null, title: "Knowledge", has_children: false };
const treeId = (arm: number, level: number) =>
  "c0000000-0000-4000-8000-" + String(arm * 100 + level).padStart(12, "0");

async function fakeAtom(validKeys: string[], prefix = "") {
  const calls: string[] = [];
  const tree = { nodes: [rootNode] as Node[], delay: 0, fail: false };
  const server = createServer((req, res) => {
    calls.push(req.url ?? "");
    res.setHeader("Content-Type", "application/json");
    if (!validKeys.some(key => req.headers.authorization === `Bearer ${key}`)) {
      res.writeHead(403).end(JSON.stringify({ error: req.headers.authorization }));
    } else if (req.url === prefix + "/api/admin/v1/status") {
      res.end(JSON.stringify({ version: 1, oidc_issuer: null }));
    } else if (req.url?.split("?")[0] === prefix + "/api/admin/v1/nodes") {
      const parent = new URL(req.url ?? "/", "http://localhost").searchParams.get("parent");
      setTimeout(() => {
        if (tree.fail) res.writeHead(503).end();
        else res.end(JSON.stringify(tree.nodes.filter(node => node.parent_node_id === parent)));
      }, tree.delay);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing Atom test address");
  return { url: `http://127.0.0.1:${address.port}${prefix}`, calls, tree, close: () => server.close() };
}

it("enforces Admin access, versions edits, and resets server-specific data", async () => {
  const db = await openIsolatedPostgres();
  const first = await fakeAtom([key, newKey], "/proxy/atom");
  const second = await fakeAtom([newKey]);
  let serverUrl = first.url;
  let logs = "";
  const app = fastify({ logger: { stream: new Writable({
    write(chunk, _encoding, callback) { logs += chunk.toString(); callback(); },
  }) } });
  registerAtomConnectionRoutes(app, {
    currentEmail: request => String(request.headers["test-email"] ?? ""),
    isAdminEmail: email => email === "admin@example.test",
  }, {
    sql: async () => db.sql as unknown as LivePostgresSql,
    config: async () => ({ atom_enabled: true, atom_server_url: serverUrl }),
  });
  const responses: string[] = [];
  async function call(method: "GET" | "PUT" | "DELETE", url: string, status: number, payload?: object, admin = true) {
    const response = await app.inject({
      method, url, payload, headers: { "test-email": admin ? "admin@example.test" : "member@example.test" },
    });
    responses.push(response.body);
    expect(response.statusCode).toBe(status);
    return response.body ? response.json() : undefined;
  }
  const state = (status = 200) => call("GET", "/api/admin/atom", status);
  const connect = (version: number | null, key: string, status = 204) =>
    call("PUT", "/api/admin/atom/connection", status, { version, key });
  const map = (version: number, status = 204, branch = branchId, folderId = "folder") =>
    call("PUT", "/api/admin/atom/mapping", status, { version, branchId: branch, ancestorIds: [], folderId });

  try {
    await db.sql`INSERT INTO folders (id, name) VALUES ('folder', 'Folder'), ('other', 'Other folder')`;
    for (const route of Object.keys(atomConnectionRequirements)) {
      const [method, url] = route.split(" ") as ["GET" | "PUT" | "DELETE", string];
      await call(method, url, 403, method === "GET" ? undefined : {}, false);
    }
    expect(await state()).toMatchObject({ state: "disconnected", version: null });
    expect(first.calls).toEqual([]);

    expect(await connect(null, "invalid-secret", 422)).toEqual({ code: "refused" });
    expect(await state()).toMatchObject({ state: "disconnected" });
    await connect(null, key);
    const initial = await state();
    expect(initial).toMatchObject({ state: "connected", issuer: "none" });
    first.tree.nodes = [rootNode, ...Array.from({ length: 10 }, (_, arm) =>
      Array.from({ length: 8 }, (_, level): Node => ({
        id: treeId(arm, level),
        parent_node_id: level === 0 ? null : treeId(arm, level - 1),
        title: level === 0 ? "Area " + arm : level === 7 ? "Rules" : "Level " + level,
        has_children: level < 7 ? 1 : 0,
      }))).flat()];
    const start = first.calls.length;
    const deep = await state();
    expect(deep.state).toBe("connected");
    expect(deep.branches).toBeUndefined();
    expect(first.calls.slice(start)).toEqual(["/proxy/atom/api/admin/v1/status"]);
    const branches = "/api/admin/atom/branches";
    expect(await call("GET", branches, 200)).toEqual(expect.arrayContaining([
      { id: branchId, title: "Knowledge", hasChildren: false },
      { id: treeId(0, 0), title: "Area 0", hasChildren: true },
    ]));
    expect(first.calls.slice(start)).toEqual(["/proxy/atom/api/admin/v1/status", "/proxy/atom/api/admin/v1/nodes"]);
    const parent = treeId(0, 6);
    expect(await call("GET", branches + "?parent=" + parent, 200)).toEqual([
      { id: treeId(0, 7), title: "Rules", hasChildren: false },
    ]);
    expect(first.calls.at(-1)).toBe("/proxy/atom/api/admin/v1/nodes?parent=" + parent);
    const chosen = {
      id: treeId(0, 7),
      label: ["Area 0", ...Array.from({ length: 6 }, (_, index) => "Level " + (index + 1)), "Rules"].join(" / "),
      ancestorIds: Array.from({ length: 7 }, (_, level) => treeId(0, level)),
    };
    await call("PUT", "/api/admin/atom/mapping", 204, {
      version: deep.version, branchId: chosen.id, ancestorIds: chosen.ancestorIds, folderId: "folder",
    });
    first.tree.fail = true;
    await call("GET", branches, 502);
    const degraded = await state();
    expect(degraded).toMatchObject({
      state: "connected", issuer: "none",
      mappings: [{ branchId: chosen.id, branchTitle: chosen.label, folderId: "folder" }],
    });
    await call("DELETE", "/api/admin/atom/mapping", 204, { version: degraded.version, branchId: chosen.id });
    Object.assign(first.tree, { nodes: [rootNode], delay: 0, fail: false });
    const restored = await state();

    await map(restored.version);
    const mapped = await state();
    expect(mapped.mappings).toEqual([{ branchId, branchTitle: "Knowledge", folderId: "folder" }]);
    expect(await map(initial.version, 409)).toEqual({ code: "stale_version" });
    expect(await map(mapped.version, 409)).toEqual({ code: "branch_taken" });
    expect(await map(mapped.version, 409, missingBranchId)).toEqual({ code: "branch_missing" });
    expect(await map(mapped.version, 409, branchId, "missing-folder")).toEqual({ code: "folder_missing" });

    await db.sql`UPDATE atom_connection SET import_decision = 'skipped', import_decided_at = now()`;
    await db.sql`INSERT INTO atom_import_handovers (kind, atom_id) VALUES ('grant', ${branchId})`;
    await connect(mapped.version, newKey);
    const replaced = await state();
    expect(replaced.mappings).toHaveLength(1);
    expect(await db.sql`SELECT import_decision FROM atom_connection`).toEqual([{ import_decision: "skipped" }]);

    serverUrl = second.url;
    expect(await state()).toMatchObject({ state: "server_changed", version: replaced.version });
    expect(second.calls).toEqual([]);
    await connect(replaced.version, newKey);
    const switched = await state();
    expect(switched.mappings).toEqual([]);
    expect(await db.sql`SELECT import_decision FROM atom_connection`).toEqual([{ import_decision: null }]);
    expect(await db.sql`SELECT * FROM atom_import_handovers`).toEqual([]);

    const nodeSnapshot = await buildNodeSnapshot(db.sql as unknown as LivePostgresSql, "local");
    const dir = await mkdtemp(join(tmpdir(), "atom-connection-test-"));
    let answers: unknown[];
    try {
      const service = new McpConfigService({ agentsConfigPath: join(dir, "agents.yaml"), modePath: join(dir, "central.json") });
      await service.applyCentralSync(nodeSnapshot);
      const handlers: Array<() => Promise<unknown>> = [];
      registerAgentConfigTools({
        registerTool: (_name: string, _definition: unknown, handler: () => Promise<unknown>) => handlers.push(handler),
      } as unknown as McpServer, { mcpConfigService: service } as McpRuntime);
      answers = await Promise.all(handlers.map(handler => handler()));
      expect(answers).toHaveLength(2);
      expect(answers.every(answer => !(answer as { isError?: boolean }).isError)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const env = buildRestrictedSessionEnv({
      baseEnv: process.env, additions: {}, restrictedCredential: "fixture-session",
      nonAdmin: true, fullSecrets: [], wsl: false,
    });
    const childEnv = execFileSync(process.execPath, ["-p", "JSON.stringify(process.env)"], { env, encoding: "utf8" });

    await map(switched.version);
    const mappedAgain = await state();
    await call("PUT", "/api/admin/atom/mapping", 204, {
      version: mappedAgain.version, branchId, ancestorIds: [], folderId: "other", previousBranchId: branchId,
    });
    const edited = await state();
    expect(edited.mappings[0].folderId).toBe("other");
    await call("DELETE", "/api/admin/atom/mapping", 204, { version: edited.version, branchId });
    const unmapped = await state();
    expect(unmapped.mappings).toEqual([]);
    await map(unmapped.version);
    const beforeDisconnect = await state();
    await db.sql`UPDATE atom_connection SET import_decision = 'skipped', import_decided_at = now()`;
    await db.sql`INSERT INTO atom_import_handovers (kind, atom_id) VALUES ('grant', ${branchId})`;
    second.tree.fail = true;
    const callCount = second.calls.length;
    await call("DELETE", "/api/admin/atom/connection", 204, { version: beforeDisconnect.version });
    expect(await state()).toMatchObject({ state: "disconnected", version: null });
    expect(second.calls).toHaveLength(callCount);
    expect(await db.sql`SELECT * FROM atom_connection`).toEqual([]);
    expect(await db.sql`SELECT * FROM atom_branch_mappings`).toEqual([]);
    expect(await db.sql`SELECT * FROM atom_import_handovers`).toEqual([]);

    const audit = await db.sql`SELECT action, reason FROM audit_entries ORDER BY occurred_at`;
    expect(audit.map(row => row.action)).toEqual([
      "atom.connection.connect", "atom.mapping.add", "atom.mapping.remove",
      "atom.mapping.add", "atom.connection.replace",
      "atom.connection.switch", "atom.mapping.add", "atom.mapping.change",
      "atom.mapping.remove", "atom.mapping.add", "atom.connection.disconnect",
    ]);
    const observable = JSON.stringify({ responses, logs, audit, answers, nodeSnapshot, childEnv });
    expect(observable).not.toContain(key);
    expect(observable).not.toContain(newKey);
    expect(observable).not.toContain("invalid-secret");
  } finally {
    await app.close();
    first.close();
    second.close();
    await db.cleanup();
  }
}, 60_000);
