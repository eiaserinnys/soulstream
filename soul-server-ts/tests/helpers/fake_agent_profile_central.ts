import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stringify } from "yaml";

import { runAgentProfileImport } from "../../src/agent_profile_import_run.js";

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]);

type Row = Record<string, unknown> & {
  version: number;
  node_bindings: Array<{ node_id: string; workspace_dir: string }>;
};

export function centralRow(agentId: string, values: Record<string, unknown> = {}): Row {
  return {
    agent_id: agentId,
    name: agentId,
    context_bundles: [],
    atom_contexts: [],
    default_preset: null,
    aliases: [],
    allowed_tools: null,
    disallowed_tools: null,
    claude_permission_mode: null,
    backend: null,
    model: null,
    max_turns: null,
    context_scope: null,
    dedicated_purpose: null,
    claude_auto_memory_enabled: null,
    requires_trusted_execution: null,
    env: null,
    mcp_profile: null,
    agents_sdk: null,
    node_bindings: [],
    version: 1,
    updated_at: "2000-01-01T00:00:00.000Z",
    ...values,
  } as Row;
}

export function fakeCentral(initial: Row[] = [], initialPortraits: Record<string, Buffer> = {}) {
  const rows = new Map(initial.map((row) => [row.agent_id as string, row]));
  const portraits = new Map(Object.entries(initialPortraits));
  const writes: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const hooks: { beforeWrite?: () => void } = {};
  const project = (row: Row) => ({ ...row, has_portrait: portraits.has(row.agent_id as string) });
  const runtime = (nodeId: string | undefined) => [...rows.values()].map((row) => {
    const { node_bindings, context_bundles: _bundles, ...rest } = project(row) as Row & { has_portrait: boolean };
    const binding = node_bindings.find((entry) => entry.node_id === nodeId);
    return { ...rest, node_binding: binding ? { workspace_dir: binding.workspace_dir } : null };
  });
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    const method = init.method ?? "GET";
    const [, id, portrait] = path.match(/^\/api\/agent-profiles\/([^/]+)(\/portrait)?$/) ?? [];
    if (method !== "GET") {
      hooks.beforeWrite?.();
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      writes.push({ method, path, body });
      if (method !== "PUT" || !id) return json({}, 405);
      if (portrait) {
        portraits.set(id, Buffer.from(String(body.data_base64), "base64"));
        return json({});
      }
      const { expected_version, ...patch } = body;
      const current = rows.get(id);
      if ((current?.version ?? null) !== expected_version) return json({}, 409);
      const next = { ...(current ?? centralRow(id)), ...patch, version: (current?.version ?? 0) + 1 } as Row;
      rows.set(id, next);
      return json(project(next));
    }
    if (path === "/api/agent-profiles") return json({ profiles: [...rows.values()].map(project) });
    if (path === "/api/agent-profiles/runtime") {
      return json({ profiles: runtime(new Headers(init.headers).get("x-soulstream-node-id") ?? undefined) });
    }
    if (portrait) {
      const body = portraits.get(id!);
      return body
        ? new Response(new Uint8Array(body), { headers: { "content-type": "image/png" } })
        : new Response(null, { status: 204 });
    }
    const row = rows.get(id!);
    return row ? json(project(row)) : json({}, 404);
  }) as typeof globalThis.fetch;

  return { fetch, rows, portraits, writes, hooks, runtime };
}

export async function nodeWithAgents(central: ReturnType<typeof fakeCentral>, nodeId: string, agents: unknown[]) {
  const directory = await mkdtemp(join(tmpdir(), `agent-profile-import-${nodeId}-`));
  const agentsConfigPath = join(directory, "agents.yaml");
  await writeFile(agentsConfigPath, stringify({ agents }));
  const run = async (...args: string[]) => {
    let output = "";
    const code = await runAgentProfileImport(
      ["--agents-config", agentsConfigPath, "--orch-url", "http://central.invalid", ...args],
      { fetch: central.fetch, env: { SOULSTREAM_NODE_ID: nodeId }, write: (text) => { output += text; } },
    );
    return { code, output: JSON.parse(output) };
  };
  return { directory, agentsConfigPath, run };
}
