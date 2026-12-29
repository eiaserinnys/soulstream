import { evaluateFolders } from "../src/board/folder_policy.js";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";

import type { ServiceCaller } from "../src/auth/service_caller.js";
import { ModelPresetAvailabilityError } from "../src/model/model_preset_availability.js";
import type { SessionCreateRouteResponse } from "../src/session/session_create_route_response.js";
import { PERSISTENT_INITIAL_INSTRUCTION } from "@soulstream/wire-schema/conversation-visibility";
import { PersistentSessionSettingsService } from "../src/session/persistent_session_settings_service.js";
import { registerPersistentSessionSettingsRoutes } from "../src/session/persistent_session_settings_routes.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

// POST /api/persistent-sessions keeps the caller's provenance: a body caller_info reaches the
// ordinary create path unchanged, and its absence leaves the create body exactly as before.

const catalog = sampleModelCatalogStore();
const PAS_AGENT = "agent-s-pas";
// 조립 지점이 주입하는 기본 실행 노드. 운영 기본값과 다른 값을 써서 주입이 동작함을 본다.
const CONFIGURED_DEFAULT_NODE = "worker-node";
const LEGACY_DEFAULT_NODE = "node-m";

type Json = Record<string, unknown>;

function buildApp(options: {
  multi?: boolean;
  discovered?: readonly Json[];
  restricted?: boolean;
  agentId?: string | null;
  profiles?: Record<string, { name: string }> | null;
  /** Presets the node advertises; undefined means every preset. */
  advertisedPresets?: readonly string[];
  /** Advertised presets that are not usable right now. */
  unavailablePresets?: readonly string[];
  defaultPasAgentId?: string | null;
  /** Nodes connected to the orchestrator; defaults to the configured node only. */
  connectedNodes?: readonly string[];
  bootstrapEnabled?: boolean;
  resolveOwnerUserId?: (email: string) => Promise<string | null>;
  isAuthenticatedServiceRequest?: (request: FastifyRequest) => boolean;
} = {}): {
  app: FastifyInstance;
  createBodies: Json[];
  sentSettings: Json[];
  service: PersistentSessionSettingsService;
  profileNodeCalls: string[];
} {
  const profileNodeCalls: string[] = [];
  const createBodies: Json[] = [];
  const sentSettings: Json[] = [];
  const rows = new Map<string, Json>();
  let created = 0;
  const service = new PersistentSessionSettingsService({ defaultExecutionNodeId:()=>CONFIGURED_DEFAULT_NODE,
    ...(options.multi === undefined ? {} : { mainPas: {
      enabled: async () => options.multi, find: async () => null,
      person: async () => ({ email:"signed-in@example.test", admin:!options.restricted }),
      options: { canUse: async () => false }, classifyExtras: async () => {},
    } as never }),
    resolveCallerId: () => "signed-in@example.test",
    resolveOwnerUserId: options.resolveOwnerUserId,
    isAuthenticatedServiceRequest: options.isAuthenticatedServiceRequest,
    connectedNodeIds: () => options.connectedNodes ?? [CONFIGURED_DEFAULT_NODE],
    reads: async () => ({
      getSession: async (sessionId: string) => rows.get(sessionId) ?? null,
      listPersistentSessions: async () => [],
    }),
    access: {
      resolveAccess: async () => ({ restricted: options.restricted ?? false, allowedFolderIds: [],
        policy: evaluateFolders("owner", [
          { id:"mine", parent_folder_id:null, kind:"home", home_user_id:"owner" },
          { id:"edit", parent_folder_id:null, kind:"normal", home_user_id:null },
          { id:"read", parent_folder_id:null, kind:"normal", home_user_id:null },
        ], [
          {role_id:"one", resource_id:"edit", level:"manage"},
          {role_id:"one", resource_id:"read", level:"view"},
        ]),
      }) as never,
      requireSessionAccess: async () => undefined,
      requireFolderAccess: async () => undefined,
    },
    catalog: { renameSession: async () => undefined },
    commands: {
      router: { routeExistingSessionPendingCommand: async (payload: Json) => payload as never },
      bridge: { sendPendingCommand: async (payload: Json) => {
        sentSettings.push(payload);
        return { persistent: true, modelChange: "none" };
      } },
      timeoutMs: 1_000,
    },
    createSession: async (
      _request: FastifyRequest | ServiceCaller,
      body: Record<string, unknown>,
    ): Promise<SessionCreateRouteResponse> => {
      createBodies.push(body);
      const sessionId = `pas-create-${++created}`;
      rows.set(sessionId, {
        session_id: sessionId,
        display_name: null,
        node_id: ctxNodeId(body),
        folder_id: typeof body.folderId === "string" ? body.folderId : null,
        agent_id: String(body.profile),
        model_preset: String(body.model_preset),
        model: `${String(body.model_preset)}-model`,
        reasoning_effort: typeof body.reasoningEffort === "string" ? body.reasoningEffort : "auto",
        metadata: [],
      });
      return { status: 201, body: { agentSessionId: sessionId } };
    },
    presets: {
      listForNode: () => options.discovered,
      resolveStaticForNode: (_nodeId: string, presetId: string) => {
        if (options.advertisedPresets !== undefined &&
          !options.advertisedPresets.includes(presetId)) {
          throw new ModelPresetAvailabilityError(
            "MODEL_PRESET_NOT_FOUND",
            `Model preset '${presetId}' is not advertised by node ${CONFIGURED_DEFAULT_NODE}`,
          );
        }
        return {
          id: presetId,
          backend: presetId.startsWith("claude-")
            ? "claude"
            : presetId.startsWith("codex-") ? "codex" : "antigravity",
          available: true,
          supported_efforts: ["high", "medium"],
          default_effort: "high",
        };
      },
      requireAvailable: (_nodeId: string, presetId: string) => {
        if (options.unavailablePresets?.includes(presetId)) {
          throw new ModelPresetAvailabilityError(
            "MODEL_PRESET_UNAVAILABLE",
            `Model preset '${presetId}' is not available right now`,
          );
        }
        return undefined as never;
      },
    },
    profiles: { listAgentProfiles: async (nodeId: string) => {
      profileNodeCalls.push(nodeId);
      return options.profiles === null
        ? undefined : options.profiles ?? { [PAS_AGENT]: { name: "새마음 (PAS)" } };
    } },
    modelCatalog: options.discovered ? {
      snapshot: () => ({ ...catalog.snapshot(), persistent_defaults: { fallback_models: [] } }),
    } : options.agentId === undefined ? catalog : {
      snapshot: () => {
        const snapshot = catalog.snapshot();
        const { agent_id: _agentId, ...defaults } = snapshot.persistent_defaults;
        return { ...snapshot, persistent_defaults: options.agentId === null
          ? defaults : { ...defaults, agent_id: options.agentId } };
      },
    },
    ...(options.bootstrapEnabled === undefined ? {} : { bootstrapEnabled: options.bootstrapEnabled }),
    ...(options.defaultPasAgentId === undefined
      ? {}
      : { defaultPasAgentId: options.defaultPasAgentId }),
  } as never);
  const app = Fastify();
  registerPersistentSessionSettingsRoutes(app, { service });
  return { app, createBodies, sentSettings, service, profileNodeCalls };
}

function ctxNodeId(body: Json): string {
  return typeof body.nodeId === "string" ? body.nodeId : LEGACY_DEFAULT_NODE;
}

function createBody(extra: Json = {}): Json {
  return {
    display_name: "새 PAS",
    agent_id: PAS_AGENT,
    initial_instruction: "",
    settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: null } },
    ...extra,
  };
}

describe("PAS create defaults from the catalog", () => {
  it("passes the resolved owner with the command that enables a new or converted PAS", async () => {
    const callers: string[] = [];
    const { app, sentSettings } = buildApp({
      resolveOwnerUserId: async email => {
        expect(sentSettings).toHaveLength(callers.length);
        callers.push(email);
        return "20000000-0000-4000-8000-000000000001";
      },
    });
    try {
      const created = await app.inject({ method: "POST", url: "/api/persistent-sessions", payload: createBody() });
      expect(created.statusCode, created.body).toBe(201);
      // The fake worker leaves the stored metadata untouched, so this row is still ordinary.
      const converted = await app.inject({
        method: "PUT", url: "/api/persistent-sessions/pas-create-1", payload: { enabled: true },
      });
      expect(converted.statusCode, converted.body).toBe(200);
      expect(callers).toEqual(["signed-in@example.test", "signed-in@example.test"]);
      const enable = { enabled: true, ownerUserId: "20000000-0000-4000-8000-000000000001" };
      expect(sentSettings).toMatchObject([enable, enable]);
    } finally {
      await app.close();
    }
  });

  it("lets an authenticated service enable persistence using the registered creator", async () => {
    const { app, sentSettings } = buildApp({
      resolveOwnerUserId: async () => { throw new Error("Service requests have no dashboard identity"); },
      isAuthenticatedServiceRequest: request => request.headers.authorization === "Bearer fixture",
    });
    try {
      const headers = { authorization: "Bearer fixture" };
      const created = await app.inject({
        method: "POST", url: "/api/persistent-sessions", payload: createBody(), headers,
      });
      expect(created.statusCode, created.body).toBe(201);
      const converted = await app.inject({
        method: "PUT", url: "/api/persistent-sessions/pas-create-1", payload: { enabled: true }, headers,
      });
      expect(converted.statusCode, converted.body).toBe(200);
      expect(sentSettings).toHaveLength(2);
      expect(sentSettings[1]).toMatchObject({ enabled: true });
      expect(sentSettings[1]).not.toHaveProperty("ownerUserId");
    } finally {
      await app.close();
    }
  });

  it("uses the configured agent when its profile is on the default node", async () => {
    const { app, service } = buildApp();
    expect(await service.createDefaults()).toMatchObject({
      node_id: CONFIGURED_DEFAULT_NODE, preferred_agent_id: PAS_AGENT, unavailable_reason: null,
    });
    await app.close();
  });

  it("uses a different agent when the catalog and node profile change", async () => {
    const { app, service } = buildApp({ agentId: "another-pas", profiles: { "another-pas": { name: "다른 PAS" } } });
    expect(await service.createDefaults()).toMatchObject({ preferred_agent_id: "another-pas", unavailable_reason: null });
    await app.close();
  });

  it("reports a configured agent missing from the default node", async () => {
    const { app, service } = buildApp({ agentId: "another-pas", profiles: {} });
    expect(await service.createDefaults()).toMatchObject({
      preferred_agent_id: null,
      unavailable_reason: `프로필 another-pas이(가) 노드 ${CONFIGURED_DEFAULT_NODE}에 없습니다.`,
      unavailable_reasons: [{ code: "profile_missing", values: { profile: "another-pas", node: CONFIGURED_DEFAULT_NODE } }],
    });
    await app.close();
  });

  it("keeps the connection reason when the configured agent's node is unavailable", async () => {
    const { app, service } = buildApp({ profiles: null });
    expect(await service.createDefaults()).toMatchObject({
      preferred_agent_id: null,
      unavailable_reason: `노드 ${CONFIGURED_DEFAULT_NODE}에 연결할 수 없어 프로필을 확인하지 못했습니다.`,
    });
    await app.close();
  });

  it("omits the preferred agent and its reason when the catalog does not set one", async () => {
    const { app, service } = buildApp({ agentId: null, profiles: null });
    expect(await service.createDefaults()).toMatchObject({ preferred_agent_id: null, unavailable_reason: null });
    await app.close();
  });
});

describe("PAS create defaults pick a connected node", () => {
  it("keeps the configured node while it is connected", async () => {
    const { app, service, profileNodeCalls } = buildApp({ connectedNodes: ["a-node", CONFIGURED_DEFAULT_NODE] });
    expect(await service.createDefaults()).toMatchObject({ node_id: CONFIGURED_DEFAULT_NODE });
    expect(profileNodeCalls).toEqual([CONFIGURED_DEFAULT_NODE]);
    await app.close();
  });

  it("falls back to the first connected node when the configured node is not connected", async () => {
    const { app, service, profileNodeCalls } = buildApp({ connectedNodes: ["a-node", "b-node"] });
    expect(await service.createDefaults()).toMatchObject({ node_id: "a-node" });
    expect(profileNodeCalls).toEqual(["a-node"]);
    await app.close();
  });

  it("returns an empty node and asks no node for profiles when none is connected", async () => {
    const { app, service, profileNodeCalls } = buildApp({ connectedNodes: [] });
    expect(await service.createDefaults()).toMatchObject({
      node_id: "", preferred_agent_id: null, unavailable_reason: null,
    });
    expect(profileNodeCalls).toEqual([]);
    await app.close();
  });
});

describe("POST /api/persistent-sessions creates on the node the form shows", () => {
  const post = (app: FastifyInstance, payload: Json = createBody()) =>
    app.inject({ method: "POST", url: "/api/persistent-sessions", payload });

  it("creates on the first connected node when the configured node is not connected", async () => {
    const { app, createBodies, profileNodeCalls } = buildApp({ connectedNodes: ["a-node"] });
    const response = await post(app);
    expect(response.statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({ nodeId: "a-node" });
    expect(new Set(profileNodeCalls)).toEqual(new Set(["a-node"]));
    await app.close();
  });

  it("keeps the configured node while it is connected", async () => {
    const { app, createBodies } = buildApp({ connectedNodes: ["a-node", CONFIGURED_DEFAULT_NODE] });
    expect((await post(app)).statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({ nodeId: CONFIGURED_DEFAULT_NODE });
    await app.close();
  });

  it("refuses with 422 and asks no node for profiles when no node is connected", async () => {
    const { app, createBodies, profileNodeCalls } = buildApp({ connectedNodes: [] });
    const response = await post(app);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: "INVALID_MODEL_PRESET" }, reason: "no_connected_node" });
    expect(JSON.stringify(response.json())).toContain("연결된 노드가 없습니다. 노드를 연결한 뒤 다시 만드세요.");
    expect(profileNodeCalls).toEqual([]);
    expect(createBodies).toEqual([]);
    await app.close();
  });

  it("keeps the bootstrap on the configured node instead of the first connected node", async () => {
    const { app, createBodies, profileNodeCalls } = buildApp({ connectedNodes: ["a-node"], bootstrapEnabled: true });
    const response = await app.inject({ method: "POST", url: "/api/persistent-sessions/bootstrap", payload: {} });
    expect(response.statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({ nodeId: CONFIGURED_DEFAULT_NODE });
    expect(profileNodeCalls).not.toContain("a-node");
    await app.close();
  });

  it("keeps all unavailable bootstrap reasons and interpolation values alongside the server message", async () => {
    const { app, service } = buildApp({ bootstrapEnabled: true, profiles: {}, advertisedPresets: [] });
    const listing = await service.createDefaults();
    const response = await app.inject({ method: "POST", url: "/api/persistent-sessions/bootstrap", payload: {} });
    expect(response.statusCode).toBe(409);
    const defaults = catalog.snapshot().persistent_defaults;
    const modelIds = [defaults.model_preset, ...defaults.fallback_models.map(model => model.model_preset)];
    expect(listing.unavailable_reasons).toEqual([
      { code: "profile_missing", values: { profile: PAS_AGENT, node: CONFIGURED_DEFAULT_NODE } },
      ...modelIds.map(model => ({ code: "model_missing", values: { model, node: CONFIGURED_DEFAULT_NODE } })),
    ]);
    expect(response.json()).toMatchObject({
      error: { code: "bootstrap_unavailable", message: listing.unavailable_reason },
      reason: "profile_missing", values: { profile: PAS_AGENT, node: CONFIGURED_DEFAULT_NODE },
      reasons: listing.unavailable_reasons,
    });
    await app.close();
  });
});

describe("PAS defaults follow the node's advertised models", () => {
  it.each([true, false])("creates without explicit defaults only when a model is available (%s)", async available => {
    const { app, createBodies } = buildApp({ discovered: [{ id: "claude-first", available }] });
    const response = await app.inject({
      method: "POST", url: "/api/persistent-sessions", payload: createBody({ settings: {} }),
    });
    if (available) {
      expect(response.statusCode).toBe(201);
      expect(createBodies[0]).toMatchObject({ model_preset: "claude-first" });
    } else {
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ reason: "no_default_model" });
    }
    await app.close();
  });

  it("keeps the production result when Claude and Codex are both advertised", async () => {
    const { app, createBodies, sentSettings, service } = buildApp({
      advertisedPresets: ["claude-sigma", "codex-6.2-quebec"],
    });

    expect(await service.createDefaults()).toMatchObject({
      node_id: CONFIGURED_DEFAULT_NODE,
      preferred_agent_id: PAS_AGENT,
      settings: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [{ model_preset: "codex-6.2-quebec", reasoning_effort: "high" }],
      },
      unavailable_reason: null,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody(),
    });
    expect(response.statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({
      model_preset: "claude-sigma",
      reasoningEffort: "high",
    });
    expect(sentSettings.at(-1)).toMatchObject({
      type: "set_persistent_session_settings",
      settings: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [{ model_preset: "codex-6.2-quebec", reasoning_effort: "high" }],
      },
    });
    await app.close();
  });

  it("promotes the Claude preset and passes an explicit empty fallback list on a Claude-only node", async () => {
    const { app, createBodies, sentSettings, service } = buildApp({
      advertisedPresets: ["claude-sigma"],
    });

    expect(await service.createDefaults()).toMatchObject({
      settings: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [],
      },
      unavailable_reason: null,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody({ settings: undefined }),
    });
    expect(response.statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({ model_preset: "claude-sigma" });
    expect(sentSettings.at(-1)).toMatchObject({
      settings: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [],
      },
    });
    await app.close();
  });

  it("uses the catalog fallback preset as the default on a Codex-only node", async () => {
    const { app, service, createBodies, sentSettings } = buildApp({ advertisedPresets: ["codex-6.2-quebec"] });

    expect(await service.createDefaults()).toMatchObject({
      settings: {
        default_model: { model_preset: "codex-6.2-quebec", reasoning_effort: "high" },
        fallback_models: [],
      },
      unavailable_reason: null,
    });
    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody({ settings: undefined }),
    });
    expect(response.statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({ model_preset: "codex-6.2-quebec", reasoningEffort: "high" });
    expect(sentSettings.at(-1)).toMatchObject({
      settings: {
        default_model: { model_preset: "codex-6.2-quebec", reasoning_effort: "high" },
        fallback_models: [],
      },
    });
    await app.close();
  });

  it("keeps no default on a Gemini-only node and creates when Gemini is requested", async () => {
    const { app, createBodies, service } = buildApp({
      advertisedPresets: ["gemini-4-lima"],
    });

    const defaults = await service.createDefaults();
    expect(defaults.settings.default_model).toEqual({ model_preset: null, reasoning_effort: null });
    expect(defaults.settings.fallback_models).toEqual([]);
    expect(defaults.unavailable_reason).toContain("claude-sigma");

    const missing = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody({ settings: undefined }),
    });
    expect(missing.statusCode).toBe(422);

    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody({
        settings: { default_model: { model_preset: "gemini-4-lima", reasoning_effort: null } },
      }),
    });
    expect(response.statusCode).toBe(201);
    expect(createBodies[0]).toMatchObject({ model_preset: "gemini-4-lima" });
    await app.close();
  });

  it("rejects an explicitly requested preset the node does not advertise", async () => {
    const { app } = buildApp({ advertisedPresets: ["claude-sigma"] });

    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody({
        settings: { default_model: { model_preset: "codex-6.2-quebec", reasoning_effort: null } },
      }),
    });
    expect(response.statusCode).toBe(422);
    await app.close();
  });

  it("uses DEFAULT_PAS_AGENT_ID over the catalog agent", async () => {
    const { app, service } = buildApp({
      defaultPasAgentId: "claude-default",
      profiles: { "claude-default": { name: "Claude" } },
    });

    expect(await service.createDefaults()).toMatchObject({
      preferred_agent_id: "claude-default",
      unavailable_reason: null,
    });
    await app.close();
  });
});

describe("POST /api/persistent-sessions caller provenance", () => {
  it("hands the body caller_info to the ordinary create path", async () => {
    const { app, createBodies } = buildApp();
    const callerInfo = {
      source: "channel_observer",
      agent_node: "node-m",
      display_name: "채널 관찰자",
      user_id: null,
      avatar_url: "/api/system/portraits/channel_observer",
    };

    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody({ caller_info: callerInfo }),
    });

    expect(response.statusCode).toBe(201);
    expect(createBodies).toHaveLength(1);
    expect(createBodies[0]!.caller_info).toEqual(callerInfo);
    await app.close();
  });

  it("rejects a caller_info that is not a JSON object", async () => {
    const { app, createBodies } = buildApp();

    for (const callerInfo of [[], null, "channel_observer", 7]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/persistent-sessions",
        payload: createBody({ caller_info: callerInfo }),
      });

      expect(response.statusCode).toBe(422);
      expect(response.json().error).toMatchObject({ code: "INVALID_REQUEST" });
    }
    expect(createBodies).toHaveLength(0);
    await app.close();
  });

  it("keeps the create body unchanged when caller_info is absent", async () => {
    const { app, createBodies } = buildApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/persistent-sessions",
      payload: createBody(),
    });

    expect(response.statusCode).toBe(201);
    expect(createBodies).toEqual([{
      profile: PAS_AGENT,
      nodeId: CONFIGURED_DEFAULT_NODE,
      model_preset: "claude-sigma",
      reasoningEffort: "high",
      initial_instruction: PERSISTENT_INITIAL_INSTRUCTION,
      bypass_concurrency_limit: true,
    }]);
    await app.close();
  });
});

it.each([[true,true,["edit","mine"]],[true,false,null],[false,true,undefined]] as const)(
  "matches creation rights for multi=%s restricted=%s", async (multi, restricted, expected) => {
    const {app} = buildApp({multi, restricted, resolveOwnerUserId:async () => "owner"});
    try {
      const url = "/api/persistent-sessions";
      const list = await app.inject({url});
      expect(list.statusCode, list.body).toBe(200);
      const ids = list.json().create_defaults.manageable_folder_ids;
      expect(Array.isArray(ids) ? ids.sort() : ids).toEqual(expected);
      if (!expected) return;
      for (const folder_id of [...expected, "read"]) {
        const result = await app.inject({method:"POST", url, payload:createBody({folder_id})});
        expect(result.statusCode, result.body).toBe(folder_id === "read" ? 403 : 201);
      }
    } finally { await app.close(); }
  });
