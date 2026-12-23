import { createHash } from "node:crypto";

import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  AgentProfileVersionConflictError,
  agentProfileRouteAuthRequirements,
  registerAgentProfileRoutes,
  registerProductionAuthGuard,
  resolveProductionRouteAuthRequirement,
  type ContextBundleRecord,
  type ContextBundleRepository,
  type AgentProfileRecord,
  type AgentProfileRepository,
} from "../src/index.js";
import type { AgentPortraitRepository } from "../src/node/agent_portrait_model.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";

const EXPECTED_PORTRAIT_MAX_BYTES = 5 * 1024 * 1024;
const AGENT_Q_PORTRAIT_BYTES = 2_186_900;

function syntheticPng(size: number): Buffer {
  const body = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(body);
  return body;
}

function portraitPayload(body: Buffer) {
  return {
    data_base64: body.toString("base64"),
    mime: "image/png",
    sha256: createHash("sha256").update(body).digest("hex"),
    expected_version: 1,
  };
}

const profile: AgentProfileRecord = {
  agentId: "agent-q",
  name: "라온빈",
  contextBundles: [],
  atomContexts: [{ node_id: "11111111-2222-3333-4444-555555555555", mode: "titles" }],
  defaultPreset: "codex-sol",
  aliases: [{ id: "agent-q_codex" }],
  allowedTools: null,
  disallowedTools: null,
  claudePermissionMode: null,
  hasPortrait: false,
  portrait: null,
  version: 1,
  createdAt: "2026-08-07T00:00:00.000Z",
  updatedAt: "2026-08-07T00:00:00.000Z",
};

function repository(overrides: Partial<AgentProfileRepository> = {}): AgentProfileRepository {
  return {
    snapshot: vi.fn(() => [profile]),
    list: vi.fn(async () => [profile]),
    get: vi.fn(async () => profile),
    put: vi.fn(async () => profile),
    delete: vi.fn(async () => true),
    ...overrides,
  };
}

function bundles(overrides: Partial<ContextBundleRepository> = {}): ContextBundleRepository {
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    put: vi.fn(async (input) => ({
      bundleId: input.bundleId,
      description: input.description,
      atomContexts: input.atomContexts,
      version: 1,
      createdAt: "2026-08-07T00:00:00.000Z",
      updatedAt: "2026-08-07T00:00:00.000Z",
    })),
    delete: vi.fn(async () => true),
    ...overrides,
  };
}

function registerRoutes(
  app: ReturnType<typeof Fastify>,
  profiles = repository(),
  contextBundles = bundles(),
  portraits: AgentPortraitRepository = createFakeAgentPortraits(),
): void {
  registerAgentProfileRoutes(app, { repository: profiles, bundleRepository: contextBundles, portraits });
}

describe("agent profile DB routes", () => {
  it("declares every CRUD and runtime route as protected", () => {
    expect(Object.values(agentProfileRouteAuthRequirements).every(Boolean)).toBe(true);
    expect(Object.keys(agentProfileRouteAuthRequirements)).toHaveLength(8);
    expect(resolveProductionRouteAuthRequirement({
      method: "PUT",
      routeUrl: "/api/agent-profiles/:agent_id",
    })).toBe(true);
  });

  it("serves runtime overlays without portrait bytes", async () => {
    const app = Fastify();
    registerRoutes(app);

    const response = await app.inject({ method: "GET", url: "/api/agent-profiles/runtime" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ profiles: [expect.objectContaining({
      agent_id: "agent-q",
      name: "라온빈",
      atom_contexts: profile.atomContexts,
      aliases: [{ id: "agent-q_codex" }],
      has_portrait: false,
      version: 1,
    })] });
    expect(response.body).not.toContain("portrait_blob");
    expect(response.json().profiles[0]).not.toHaveProperty("created_at");
    expect(response.json().profiles[0]).not.toHaveProperty("context_bundles");
    expect(response.json().profiles[0]).not.toHaveProperty("effective_atom_contexts");
    await app.close();
  });

  it("keeps portrait metadata out of paired-node runtime responses", async () => {
    const app = Fastify();
    const portrait = { mime: "image/png", size: 8, sha256: "a".repeat(64) } as const;
    registerProductionAuthGuard(app, {
      resolveTokenAccess: async () => ({ ok: true }),
      nodeCredentials: {
        resolve: (token) => token === "paired-node" ? {
          credential_id: "test-credential",
          node_id: "portable",
          company_pc: false,
        } : null,
        onRevoked: () => () => {},
      },
    });
    registerRoutes(app, repository({
      list: async () => [{ ...profile, hasPortrait: true, portrait }],
    }));

    try {
      const url = "/api/agent-profiles/runtime";
      const node = await app.inject({ url, headers: { authorization: "Bearer paired-node" } });
      const service = await app.inject({ url, headers: { authorization: "Bearer service-token" } });
      expect(node.statusCode).toBe(200);
      expect(service.statusCode).toBe(200);
      expect(node.json().profiles[0]).toEqual({
        allow_host_and_knowledge: false,
        agent_id: profile.agentId,
        name: profile.name,
        atom_contexts: profile.atomContexts,
        default_preset: profile.defaultPreset,
        reasoning_effort: null,
        aliases: profile.aliases,
        allowed_tools: null,
        disallowed_tools: null,
        claude_permission_mode: null,
        backend: null, model: null, max_turns: null, context_scope: null,
        claude_auto_memory_enabled: null, requires_trusted_execution: null, env: null,
        mcp_profile: null, agents_sdk: null, always_load_tools: null, node_binding: null,
        has_portrait: true,
        version: profile.version,
        updated_at: profile.updatedAt,
      });
      expect(service.json().profiles[0].portrait).toEqual(portrait);
    } finally {
      await app.close();
    }
  });

  it("returns raw and effective contexts on profile reads", async () => {
    const app = Fastify();
    registerRoutes(app);

    const response = await app.inject({ method: "GET", url: "/api/agent-profiles" });
    const detail = await app.inject({ method: "GET", url: "/api/agent-profiles/agent-q" });

    expect(response.statusCode).toBe(200);
    expect(response.json().profiles[0]).toMatchObject({
      context_bundles: [],
      atom_contexts: profile.atomContexts,
      effective_atom_contexts: profile.atomContexts,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      context_bundles: [],
      atom_contexts: profile.atomContexts,
      effective_atom_contexts: profile.atomContexts,
    });
    await app.close();
  });

  it("expands bundles in reference order before profile contexts and preserves applies_when", async () => {
    const ownContext = {
      node_id: "11111111-2222-3333-4444-555555555555",
      applies_when: { source: ["browser"] },
    };
    const profileWithBundles = { ...profile, contextBundles: ["first", "second"], atomContexts: [ownContext] };
    const profileRepo = repository({ list: vi.fn(async () => [profileWithBundles]) });
    const bundleRows: ContextBundleRecord[] = [
      {
        bundleId: "first",
        description: "first",
        atomContexts: [{ node_id: "21111111-2222-3333-4444-555555555555", applies_when: { source: ["agent"] } }],
        version: 1,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      },
      {
        bundleId: "second",
        description: "second",
        atomContexts: [{ node_id: "31111111-2222-3333-4444-555555555555" }],
        version: 1,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      },
    ];
    const bundleRepo = bundles({ list: vi.fn(async () => bundleRows) });
    const app = Fastify();
    registerRoutes(app, profileRepo, bundleRepo);

    const response = await app.inject({ method: "GET", url: "/api/agent-profiles/runtime" });

    expect(response.statusCode).toBe(200);
    expect(response.json().profiles[0].atom_contexts).toEqual([
      bundleRows[0]!.atomContexts[0],
      bundleRows[1]!.atomContexts[0],
      ownContext,
    ]);
    expect(bundleRepo.list).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("rejects unknown and duplicate bundle references before profile writes", async () => {
    const put = vi.fn(async () => profile);
    const app = Fastify();
    registerRoutes(app, repository({ put }), bundles());

    const unknown = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q",
      payload: {
        name: "라온빈",
        atom_contexts: [],
        context_bundles: ["missing", "other"],
        default_preset: null,
        aliases: [],
        expected_version: null,
      },
    });
    const duplicate = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q",
      payload: {
        name: "라온빈",
        atom_contexts: [],
        context_bundles: ["missing", "missing"],
        default_preset: null,
        aliases: [],
        expected_version: null,
      },
    });

    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().detail).toBe("unknown context bundles: missing, other");
    expect(duplicate.statusCode).toBe(422);
    expect(put).not.toHaveBeenCalled();
    await app.close();
  });

  it("validates optimistic create and maps conflicts to 409", async () => {
    const put = vi.fn(async () => { throw new AgentProfileVersionConflictError("agent-q"); });
    const app = Fastify();
    registerRoutes(app, repository({ put }));

    const response = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q",
      payload: {
        name: "라온빈",
        atom_contexts: [],
        default_preset: null,
        aliases: ["agent-q_codex"],
        allowedTools: null,
        disallowedTools: null,
        claudePermissionMode: null,
        expected_version: null,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "agent_profile_version_conflict" });
    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      agentId: "agent-q",
      contextBundles: [],
      expectedVersion: null,
    }), { channel: "web", userId: undefined });
    await app.close();
  });

  it("rejects portrait MIME that disagrees with the bytes", async () => {
    const app = Fastify();
    registerRoutes(app);
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

    const response = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q/portrait",
      payload: {
        data_base64: pngHeader.toString("base64"),
        mime: "image/jpeg",
        expected_version: 1,
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().detail).toContain("does not match");
    await app.close();
  });

  it("accepts the observed 2,916,002-byte portrait import payload", async () => {
    const portraits = createFakeAgentPortraits();
    const putPortrait = vi.spyOn(portraits, "put");
    const app = Fastify();
    registerRoutes(app, repository(), bundles(), portraits);
    const payload = portraitPayload(syntheticPng(AGENT_Q_PORTRAIT_BYTES));

    expect(Buffer.byteLength(JSON.stringify(payload), "utf8")).toBe(2_916_002);
    const response = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q/portrait",
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(putPortrait).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({ length: AGENT_Q_PORTRAIT_BYTES }),
    }));
    await app.close();
  });

  it("accepts a 5MiB portrait and rejects one byte over with 422", async () => {
    const app = Fastify();
    registerRoutes(app);

    const atLimit = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q/portrait",
      payload: portraitPayload(syntheticPng(EXPECTED_PORTRAIT_MAX_BYTES)),
    });
    const overLimit = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q/portrait",
      payload: portraitPayload(syntheticPng(EXPECTED_PORTRAIT_MAX_BYTES + 1)),
    });

    expect(atLimit.statusCode).toBe(200);
    expect(overLimit.statusCode).toBe(422);
    expect(overLimit.json().detail).toContain("5MiB");
    await app.close();
  });

  it("keeps the default 1MiB body limit on non-portrait profile writes", async () => {
    const app = Fastify();
    registerRoutes(app);

    const response = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q",
      payload: {
        name: "x".repeat(1024 * 1024),
        atom_contexts: [],
        default_preset: null,
        aliases: [],
        expected_version: 1,
      },
    });

    expect(response.statusCode).toBe(413);
    await app.close();
  });

  it("rejects atom context node ids that cannot execute as YAML profile contexts", async () => {
    const app = Fastify();
    registerRoutes(app);

    const response = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q",
      payload: {
        name: "라온빈",
        atom_contexts: [{ node_id: "not-a-uuid" }],
        default_preset: null,
        aliases: [],
        expected_version: null,
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().detail).toContain("UUID");
    await app.close();
  });

  it("preserves applies_when objects in JSONB profile writes", async () => {
    const put = vi.fn(async () => profile);
    const app = Fastify();
    registerRoutes(app, repository({ put }));

    const response = await app.inject({
      method: "PUT",
      url: "/api/agent-profiles/agent-q",
      payload: {
        name: "라온빈",
        atom_contexts: [{
          node_id: "11111111-2222-3333-4444-555555555555",
          mode: "titles",
          applies_when: {
            source: ["agent"],
            future_field: ["future-value"],
          },
        }],
        default_preset: null,
        aliases: [],
        expected_version: 1,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      atomContexts: [{
        node_id: "11111111-2222-3333-4444-555555555555",
        mode: "titles",
        applies_when: {
          source: ["agent"],
          future_field: ["future-value"],
        },
      }],
    }), { channel: "web", userId: undefined });
    await app.close();
  });
});

function storingRepository(): AgentProfileRepository {
  let stored: AgentProfileRecord = { ...profile, contextBundles: ["people"] };
  return repository({
    list: async () => [stored],
    get: async () => stored,
    put: async (input) => {
      const { expectedVersion: _expectedVersion, ...written } = input;
      stored = { ...stored, ...written, version: stored.version + 1 };
      return stored;
    },
  });
}

describe("agent profile tool restriction fields", () => {
  const base = { name: "라온빈", atom_contexts: [], aliases: [], expected_version: 1 };
  const peopleBundles = () => bundles({
    list: async () => [{
      bundleId: "people", description: "", atomContexts: [], version: 1,
      createdAt: "2026-08-07T00:00:00.000Z", updatedAt: "2026-08-07T00:00:00.000Z",
    }],
  });

  async function readBack(app: ReturnType<typeof Fastify>) {
    const one = (await app.inject({ method: "GET", url: "/api/agent-profiles/agent-q" })).json();
    const runtime = (await app.inject({ method: "GET", url: "/api/agent-profiles/runtime" })).json();
    return [one, runtime.profiles[0]];
  }

  it.each([
    { allowed_tools: ["Read"], disallowed_tools: ["Bash(git push:*)"], claude_permission_mode: "dontAsk" },
    { allowed_tools: [], disallowed_tools: [], claude_permission_mode: "plan" },
    { allowed_tools: null, disallowed_tools: null, claude_permission_mode: null },
  ])("returns %o from the single and runtime reads exactly as written", async (fields) => {
    const app = Fastify();
    registerRoutes(app, storingRepository(), peopleBundles());

    const put = await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, ...fields } });

    expect(put.statusCode).toBe(200);
    for (const body of await readBack(app)) expect(body).toMatchObject(fields);
    await app.close();
  });

  it.each([
    ["mcp__soulstream__get_session_name"],
    [],
    null,
  ])("returns always_load_tools %j from the single and runtime reads exactly as written", async (always_load_tools) => {
    const app = Fastify();
    registerRoutes(app, storingRepository(), peopleBundles());

    const put = await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, always_load_tools } });

    expect(put.statusCode).toBe(200);
    for (const body of await readBack(app)) expect(body).toMatchObject({ always_load_tools });
    await app.close();
  });

  it("answers 422 to a non-array always_load_tools without writing", async () => {
    const put = vi.fn(async () => profile);
    const app = Fastify();
    registerRoutes(app, repository({ put }));

    const response = await app.inject({
      method: "PUT", url: "/api/agent-profiles/agent-q",
      payload: { ...base, always_load_tools: "mcp__soulstream__load_skill" },
    });

    expect(response.statusCode).toBe(422);
    expect(put).not.toHaveBeenCalled();
    await app.close();
  });

  it("keeps always_load_tools when the PUT body omits it", async () => {
    const app = Fastify();
    registerRoutes(app, storingRepository(), peopleBundles());
    const always_load_tools = ["mcp__soulstream__load_skill"];
    await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, always_load_tools } });

    const put = await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, expected_version: 2 } });

    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ always_load_tools });
    await app.close();
  });

  it("keeps the current values of fields the PUT body omits", async () => {
    const app = Fastify();
    registerRoutes(app, storingRepository(), peopleBundles());
    const fields = { allowed_tools: [], disallowed_tools: ["Bash"], claude_permission_mode: "plan" };
    await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, ...fields } });

    const put = await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, expected_version: 2 } });

    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ ...fields, context_bundles: ["people"], default_preset: "codex-sol" });
    await app.close();
  });

  it.each([
    { claude_permission_mode: "yolo" },
    { allowed_tools: "Read" },
    { disallowed_tools: [1] },
  ])("answers 400 to %o without writing", async (fields) => {
    const put = vi.fn(async () => profile);
    const app = Fastify();
    registerRoutes(app, repository({ put }));

    const response = await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-q", payload: { ...base, ...fields } });

    expect(response.statusCode).toBe(400);
    expect(put).not.toHaveBeenCalled();
    await app.close();
  });
});

it("lets Admins create and move categories and refuses deletion while occupied", async () => {
  const { agentRolesTestApp } = await import("./helpers/agent_roles_test_app.js");
  const { app, sql, close, denyAdmin } = await agentRolesTestApp();
  const change = (payload: object) => app.inject({ method: "POST", url: "/api/admin/agent-categories", payload });
  try {
    const parent = await change({ action: "save", name: "Parent", parentId: null });
    const child = await change({ action: "save", name: "Child", parentId: null });
    expect(parent.statusCode, parent.body).toBe(200);
    expect(child.statusCode, child.body).toBe(200);
    const parentId = parent.json().id;
    const id = child.json().id;
    expect((await change({ action: "save", id, name: "Renamed", parentId })).statusCode).toBe(200);
    expect((await change({ action: "delete", id: parentId })).statusCode).toBe(409);
    const placed = await app.inject({ method: "POST", url: "/api/admin/agent-profile-category",
      payload: { agentId: "test-agent", categoryId: id } });
    expect(placed.statusCode, placed.body).toBe(200);
    expect(await sql`SELECT category_id FROM agent_profiles WHERE agent_id='test-agent'`).toEqual([{ category_id: id }]);
    expect((await change({ action: "delete", id })).statusCode).toBe(409);
    denyAdmin();
    expect((await change({ action: "save", name: "Forbidden", parentId: null })).statusCode).toBe(403);
  } finally {
    await close();
  }
});
