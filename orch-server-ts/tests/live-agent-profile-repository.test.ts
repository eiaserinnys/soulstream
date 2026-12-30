import { describe, expect, it } from "vitest";

import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import {
  AgentProfileVersionConflictError,
  createLiveAgentProfileRepository,
  type LiveDbSqlResolver,
  type LivePostgresSql,
} from "../src/index.js";

const portraitBody = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function centralPortraits() {
  return createFakeAgentPortraits([
    { agentId: "agent-q", body: portraitBody, mime: "image/png", sha256: "a".repeat(64) },
  ]);
}

function harness(responses: Array<readonly Record<string, unknown>[]>, portraits = centralPortraits()) {
  const queries: string[] = [];
  const parameters: unknown[][] = [];
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    queries.push(query);
    parameters.push(values);
    if (/ensure_audit_entries_partition|INSERT INTO audit_entries/.test(query)) return Promise.resolve([]);
    if (/^\s*(DELETE FROM|INSERT INTO) agent_profile_node_bindings/.test(query)) return Promise.resolve([]);
    return Promise.resolve(responses.shift() ?? []);
  }) as LivePostgresSql;
  Object.assign(sql, { json: (value: unknown) => value, begin: async (fn: (tx: LivePostgresSql) => Promise<unknown>) => fn(sql) });
  const resolver: LiveDbSqlResolver = {
    resolveSql: async () => sql,
    close: async () => undefined,
  };
  return { repository: createLiveAgentProfileRepository(resolver, portraits), queries, parameters, portraits };
}

const row = {
  agent_id: "agent-q",
  name: "라온빈",
  context_bundles: ["people", "general"],
  atom_contexts: [{ node_id: "11111111-2222-3333-4444-555555555555" }],
  default_preset: "codex-sol",
  aliases: [{ id: "agent-q_codex" }],
  version: 2,
  created_at: new Date("2026-08-07T00:00:00.000Z"),
  updated_at: new Date("2026-08-07T01:00:00.000Z"),
};

const lockedSummary = { summary_mode: false, summary_result_form: null };

describe("live agent profile repository", () => {
  it("maps profile and portrait metadata without returning bytes", async () => {
    const { repository } = harness([[row]]);

    await expect(repository.list()).resolves.toEqual([{
      agentId: "agent-q",
      name: "라온빈",
      summaryMode: false,
      summaryResultForm: null,
      ownerUserId: null,
      ownerDisplayName: null,
      contextBundles: ["people", "general"],
      atomContexts: row.atom_contexts,
      defaultPreset: "codex-sol",
      aliases: [{ id: "agent-q_codex" }],
      allowedTools: null,
      disallowedTools: null,
      claudePermissionMode: null,
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
      hasPortrait: true,
      portrait: { mime: "image/png", size: 4, sha256: "a".repeat(64) },
      version: 2,
      createdAt: "2026-08-07T00:00:00.000Z",
      updatedAt: "2026-08-07T01:00:00.000Z",
    }]);
    expect(repository.snapshot()).toEqual([
      expect.objectContaining({ agentId: "agent-q", version: 2 }),
    ]);
  });

  it("keeps the synchronous routing snapshot current across writes and deletes", async () => {
    const created = { ...row, version: 1 };
    const updated = { ...row, name: "라온빈 DB", version: 2 };
    const { repository } = harness([[created], [lockedSummary], [updated], [{ agent_id: "agent-q" }]]);

    await repository.put({
      agentId: "agent-q",
      name: "라온빈",
      contextBundles: [],
      atomContexts: [],
      defaultPreset: null,
      aliases: [],
      allowedTools: null,
      disallowedTools: null,
      claudePermissionMode: null,
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
      expectedVersion: null,
    });
    expect(repository.snapshot()).toEqual([
      expect.objectContaining({ agentId: "agent-q", version: 1 }),
    ]);

    await repository.put({
      agentId: "agent-q",
      name: "라온빈 DB",
      contextBundles: ["people"],
      atomContexts: [],
      defaultPreset: "codex-sol",
      aliases: [],
      allowedTools: null,
      disallowedTools: null,
      claudePermissionMode: null,
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
      expectedVersion: 1,
    });
    expect(repository.snapshot()).toEqual([
      expect.objectContaining({ name: "라온빈 DB", version: 2 }),
    ]);

    await expect(repository.delete("agent-q", 2)).resolves.toBe(true);
    expect(repository.snapshot()).toEqual([]);
  });

  it("requires null expectedVersion for create and exact version for update", async () => {
    const create = harness([[{ ...row, version: 1 }]]);
    await expect(create.repository.put({
      agentId: "agent-q",
      name: "라온빈",
      contextBundles: [],
      atomContexts: [],
      defaultPreset: null,
      aliases: [],
      allowedTools: null,
      disallowedTools: null,
      claudePermissionMode: null,
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
      expectedVersion: null,
    })).resolves.toMatchObject({ version: 1 });
    expect(create.queries[0]).toContain("INSERT INTO agent_profiles");

    const conflict = harness([[]]);
    await expect(conflict.repository.put({
      agentId: "agent-q",
      name: "라온빈",
      contextBundles: [],
      atomContexts: [],
      defaultPreset: null,
      aliases: [],
      allowedTools: null,
      disallowedTools: null,
      claudePermissionMode: null,
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
      expectedVersion: 4,
    })).rejects.toBeInstanceOf(AgentProfileVersionConflictError);
    expect(conflict.queries[0]).toContain("AND version =");
  });

  it("writes the creator as owner only on insert", async () => {
    const creator = "10000000-0000-4000-8000-000000000001";
    const changer = "10000000-0000-4000-8000-000000000002";
    const owned = { ...row, owner_user_id: creator };
    const { repository, queries, parameters } = harness([
      [{ ...owned, version: 1 }],
      [], // Insert the creator's role assignments.
      [{ display_name: "Creator" }],
      [lockedSummary],
      [{ ...owned, version: 2 }],
      [{ display_name: "Creator" }],
    ]);
    const input = {
      agentId: "agent-q", name: "New profile", contextBundles: [], atomContexts: [],
      defaultPreset: null, aliases: [], allowedTools: null, disallowedTools: null,
      claudePermissionMode: null, backend: null, model: null, max_turns: null,
      allow_host_and_knowledge: false, reasoning_effort: null,
      context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null,
      env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
    };

    await expect(repository.put({ ...input, expectedVersion: null }, { userId: creator, channel: "web" }))
      .resolves.toMatchObject({ ownerUserId: creator, ownerDisplayName: "Creator" });
    await expect(repository.put({ ...input, expectedVersion: 1 }, { userId: changer, channel: "web" }))
      .resolves.toMatchObject({ ownerUserId: creator, ownerDisplayName: "Creator" });

    const insert = queries.findIndex(query => query.includes("INSERT INTO agent_profiles"));
    expect(queries[insert]?.split("VALUES")[0]).toContain("owner_user_id");
    expect(parameters[insert]).toContain(creator);
    const update = queries.findIndex(query => query.includes("UPDATE agent_profiles"));
    expect(queries[update]?.split("WHERE")[0]).toMatch(/UPDATE agent_profiles SET/);
    expect(queries[update]?.split("WHERE")[0]).not.toContain("owner_user_id");
    expect(parameters[update]).not.toContain(changer);
  });

  it("takes portrait presence from the central store and ignores the retired profile columns", async () => {
    const withLegacyColumns = { ...row, portrait_blob: portraitBody, portrait_mime: "image/gif", portrait_sha256: "c".repeat(64) };
    const { repository, portraits } = harness([[withLegacyColumns], [{ ...row, agent_id: "keke", name: "keke" }]]);

    await expect(repository.list()).resolves.toEqual([
      expect.objectContaining({
        hasPortrait: true,
        portrait: { mime: "image/png", size: 4, sha256: "a".repeat(64) },
      }),
    ]);
    await portraits.remove("agent-q");
    expect(repository.snapshot()).toEqual([
      expect.objectContaining({ agentId: "agent-q", hasPortrait: false, portrait: null }),
    ]);
    await expect(repository.get("keke")).resolves.toMatchObject({ hasPortrait: false, portrait: null });
  });

  it("treats the pre-migration undefined table as an empty dual-read source", async () => {
    const undefinedTable = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const sql = (() => { throw undefinedTable; }) as unknown as LivePostgresSql;
    Object.assign(sql, { json: (value: unknown) => value });
    const repository = createLiveAgentProfileRepository({
      resolveSql: async () => sql,
      close: async () => undefined,
    }, createFakeAgentPortraits());

    await expect(repository.list()).resolves.toEqual([]);
    await expect(repository.get("agent-q")).resolves.toBeNull();
  });
});

function storingSql() {
  let stored: Record<string, unknown> = {};
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    if (/^\s*(DELETE FROM|INSERT INTO) agent_profile_node_bindings/.test(query)) return Promise.resolve([]);
    const inserted = /INSERT INTO agent_profiles \(([^)]*)\)/.exec(query)?.[1]?.split(",").map((name) => name.trim());
    const assigned = inserted ?? (query.includes("UPDATE agent_profiles")
      ? [...query.matchAll(/(\w+) = \?/g)].map((match) => match[1]!)
      : []);
    if (assigned.length > 0) {
      stored = {
        ...stored,
        ...Object.fromEntries(assigned.map((column, index) => [column, values[index]])),
        version: 1,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    }
    return Promise.resolve([stored]);
  }) as LivePostgresSql;
  Object.assign(sql, { json: (value: unknown) => JSON.stringify(value), begin: async (fn: (tx: LivePostgresSql) => Promise<unknown>) => fn(sql) });
  return { sql, stored: () => stored };
}

describe("live agent profile repository tool restriction fields", () => {
  it("keeps SQL NULL and an empty list apart through writes and reads", async () => {
    const { sql, stored } = storingSql();
    const repository = createLiveAgentProfileRepository(
      { resolveSql: async () => sql, close: async () => undefined },
      createFakeAgentPortraits(),
    );
    const write = {
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: "focused" as const, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, always_load_tools: null, node_bindings: [],
      agentId: "agent-a", name: "Agent A", contextBundles: [], atomContexts: [], defaultPreset: null, aliases: [],
    };
    const empty = { allowedTools: [], disallowedTools: null, claudePermissionMode: null };

    await expect(repository.put({ ...write, ...empty, expectedVersion: null })).resolves.toMatchObject(empty);
    expect(stored()).toMatchObject({ context_scope: "focused", allowed_tools: "[]", disallowed_tools: null, claude_permission_mode: null });
    await expect(repository.get("agent-a")).resolves.toMatchObject({ ...empty, context_scope: "focused" });

    const swapped = { allowedTools: null, disallowedTools: [], claudePermissionMode: "plan" as const };
    await expect(repository.put({ ...write, ...swapped, expectedVersion: 1 })).resolves.toMatchObject(swapped);
    expect(stored()).toMatchObject({ allowed_tools: null, disallowed_tools: "[]", claude_permission_mode: "plan" });
    await expect(repository.list()).resolves.toEqual([expect.objectContaining(swapped)]);
  });

  it("keeps SQL NULL, an empty list and a list apart for always_load_tools", async () => {
    const { sql, stored } = storingSql();
    const repository = createLiveAgentProfileRepository(
      { resolveSql: async () => sql, close: async () => undefined },
      createFakeAgentPortraits(),
    );
    const write = {
      backend: null, model: null, reasoning_effort: null, allow_host_and_knowledge: false, max_turns: null, context_scope: null, claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null, mcp_profile: null, agents_sdk: null, node_bindings: [],
      agentId: "agent-a", name: "Agent A", contextBundles: [], atomContexts: [], defaultPreset: null, aliases: [],
      allowedTools: null, disallowedTools: null, claudePermissionMode: null,
    };

    await expect(repository.put({ ...write, always_load_tools: null, expectedVersion: null }))
      .resolves.toMatchObject({ always_load_tools: null });
    expect(stored()).toMatchObject({ always_load_tools: null });

    await expect(repository.put({ ...write, always_load_tools: [], expectedVersion: 1 }))
      .resolves.toMatchObject({ always_load_tools: [] });
    expect(stored()).toMatchObject({ always_load_tools: "[]" });

    const listed = ["mcp__soulstream__get_session_name"];
    await expect(repository.put({ ...write, always_load_tools: listed, expectedVersion: 2 }))
      .resolves.toMatchObject({ always_load_tools: listed });
    await expect(repository.get("agent-a")).resolves.toMatchObject({ always_load_tools: listed });
  });
});
