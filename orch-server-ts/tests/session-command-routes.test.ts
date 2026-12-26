import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  InMemoryNodeRegistry,
  NodeCommandTransportHub,
  PerNodeSessionCache,
  SessionCommandTransportBridge,
  SessionCommandRouter,
  createApp,
  loadContractFixtures,
  registerSessionCommandRoutes,
  sessionCommandRouteAuthRequirements,
  type CreateSessionNodeCommandPayload,
  type NodeRegistrationPayload,
  type SessionCommandRouteOptions,
} from "../src/index.js";
import { ModelPresetAvailabilityError } from
  "../src/model/model_preset_availability.js";

describe("session command HTTP route harness", () => {
  const fixtures = loadContractFixtures();
  const reconnect = fixtures.fakeNodeReconnect;
  const upstream = fixtures.upstreamWsWire;
  const config = {
    environment: "test" as const,
    databaseUrl: "postgresql://test/test",
    authBearerToken: "test-token",
  };
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  type Sent = Record<string, unknown>;
  type RoutedApp = ReturnType<typeof createApp>;
  type NodeRegistration = Parameters<InMemoryNodeRegistry["registerNode"]>[0];
  interface NodeCtx {
    app: RoutedApp;
    sent: Sent[];
    registry: InMemoryNodeRegistry;
    transports: NodeCommandTransportHub;
    router: SessionCommandRouter;
    bridge: SessionCommandTransportBridge;
    nodeId: string;
    connectionId: string;
    post: (payload: InjectOptions["payload"]) => Promise<LightMyRequestResponse>;
  }
  interface NodeAppOptions {
    registration?: NodeRegistration;
    reply?: (message: Sent) => Sent | null;
    onSend?: (message: Sent, ctx: NodeCtx) => void;
    beforeAttach?: (ctx: NodeCtx) => Promise<void>;
    routes?: Partial<SessionCommandRouteOptions>;
  }

  function createHarness() {
    const sessionCache = new PerNodeSessionCache();
    const registry = new InMemoryNodeRegistry({
      sessionCache,
      nowMs: () => 1_700_000_000_000,
      requestIdGenerator: ({ sequence, commandType, nowMs }) =>
        `route-${commandType}-${sequence}-${nowMs}`,
    });
    const transports = new NodeCommandTransportHub();
    const router = new SessionCommandRouter({ registry });
    const bridge = new SessionCommandTransportBridge({ registry, transports });
    return { registry, transports, router, bridge };
  }

  function registerNode(registry: InMemoryNodeRegistry): string {
    const connectionId = registry.registerNode(
      reconnect.registration as NodeRegistrationPayload,
    ).node.connectionId;
    registry.receiveNodeMessage("fake-node", {
      type: "runner_inventory",
      running_session_ids: [],
    });
    return connectionId;
  }

  async function createExistingSession(
    registry: InMemoryNodeRegistry,
  ): Promise<void> {
    const command = registry.createCommand(
      "fake-node",
      reconnect.command as CreateSessionNodeCommandPayload,
    );
    registry.receiveNodeMessage("fake-node", {
      type: "session_created",
      session: { agent_session_id: "sess-contract", status: "running" },
    });
    registry.receiveNodeMessage("fake-node", {
      ...reconnect.ack,
      requestId: command.requestId,
    });
    await expect(command.result).resolves.toMatchObject({
      agentSessionId: "sess-contract",
    });
  }

  function createRoutedApp(routes: Partial<SessionCommandRouteOptions> = {}) {
    const harness = createHarness();
    const app = createApp({
      config,
      sessionCommandRoutes: {
        nodeCredentials: null,
        router: harness.router,
        bridge: harness.bridge,
        ...routes,
      },
    });
    return { ...harness, app };
  }

  const sessionCreated = (message: Sent): Sent => ({
    type: "session_created",
    requestId: message.requestId,
    agentSessionId: message.agentSessionId,
  });

  async function withNodeApp(
    options: NodeAppOptions,
    run: (ctx: NodeCtx) => Promise<void>,
  ): Promise<void> {
    const { registration, reply = sessionCreated, onSend, beforeAttach, routes } = options;
    const routed = createRoutedApp(routes);
    const nodeId = registration === undefined ? "fake-node" : registration.node_id;
    const connectionId = registration === undefined
      ? registerNode(routed.registry)
      : routed.registry.registerNode(registration).node.connectionId;
    const ctx: NodeCtx = {
      ...routed,
      sent: [],
      nodeId,
      connectionId,
      post: (payload) => routed.app.inject({ method: "POST", url: "/api/sessions", payload }),
    };
    try {
      await beforeAttach?.(ctx);
      ctx.transports.attach({ nodeId, connectionId, transport: { send: (data) => {
        const message = JSON.parse(data) as Sent;
        ctx.sent.push(message);
        onSend?.(message, ctx);
        const response = reply(message);
        if (response !== null) {
          ctx.registry.receiveNodeMessage({ nodeId, connectionId }, response);
        }
      } } });
      await run(ctx);
    } finally { await ctx.app.close(); }
  }

  const named = <T extends { name: string }>(rows: T[]) => rows.map((row) => [row.name, row] as const);

  const createBody = (extra: Record<string, unknown> = {}) =>
    ({ prompt: "hello", profile: "claude-agent-q", ...extra });

  it.each(["attachmentPaths", "attachment_paths"])("forwards %s as the worker attachment_paths contract", (key) =>
    withNodeApp({}, async ({ sent, post }) => {
      const result = await post({
        initial_instruction: "첨부를 확인해줘", profile: "claude-agent-q", [key]: ["/node-b/draft/image.png"],
      });
      expect(result.statusCode).toBe(201);
      expect(sent[0]!.attachment_paths).toEqual(["/node-b/draft/image.png"]);
      expect(sent[0]).not.toHaveProperty("attachmentPaths");
    }));

  describe("attachment input admission on create", () => {
    type Admit = NonNullable<SessionCommandRouteOptions["admitAttachmentInput"]>;
    type AdmitInput = Parameters<Admit>[1];
    type AdmitCall = { caller: unknown; input: AdmitInput };
    type SeenBody = { body: Record<string, unknown>; snapshot: string };

    function withAdmission(
      admit: Admit | undefined,
      run: (ctx: NodeCtx & { seenBodies: SeenBody[] }) => Promise<void>,
    ): Promise<void> {
      const seenBodies: SeenBody[] = [];
      const createSessionLifecycle = { prepare: async ({ body }: { body: Record<string, unknown> }) => {
        seenBodies.push({ body, snapshot: JSON.stringify(body) });
        return { payload: body };
      } };
      return withNodeApp({ routes: {
        createSessionLifecycle,
        ...(admit === undefined ? {} : { admitAttachmentInput: admit }),
      } }, (ctx) => run({ ...ctx, seenBodies }));
    }

    function admitting(result: Awaited<ReturnType<Admit>>, calls: AdmitCall[] = []): Admit {
      return async (caller, input) => { calls.push({ caller, input }); return result; };
    }

    const profile = "claude-agent-q";
    const emptyAdmission = { attachment_ids: [], attachment_paths: [], attachment_bindings: [] };

    it("admits ID-only input on the selected node and sends only the new keys to the worker", async () => {
      const calls: AdmitCall[] = [];
      await withAdmission(admitting(
        { attachment_ids: ["att-1"], attachment_paths: [], attachment_bindings: [] }, calls,
      ), async ({ sent, seenBodies, router, post }) => {
        const createSession = vi.spyOn(router, "createSession");
        const posted = { prompt: "", profile, attachment_ids: ["att-1"] };
        const response = await post(posted);

        expect(response.statusCode).toBe(201);
        expect(response.json()).toEqual({ agentSessionId: sent[0]!.agentSessionId, nodeId: "fake-node", prompt: "" });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.caller).toHaveProperty("headers");
        expect(calls[0]!.input).toEqual({ sessionId: sent[0]!.agentSessionId, nodeId: "fake-node", attachmentIds: ["att-1"] });
        expect(createSession.mock.calls[0]![0]).toMatchObject({ nodeId: "fake-node", profile });
        expect(sent[0]).toMatchObject({ type: "create_session", prompt: "", attachment_ids: ["att-1"] });
        expect(sent[0]).not.toHaveProperty("attachment_bindings");
        expect(sent[0]).not.toHaveProperty("attachment_paths");
        expect(sent[0]).not.toHaveProperty("attachmentIds");
        expect(seenBodies[0]!.body).toEqual(posted);
        expect(JSON.stringify(seenBodies[0]!.body)).toBe(seenBodies[0]!.snapshot);
      });
    });

    it("keeps the original path and carries the alias-resolved id and binding", async () => {
      const path = "/incoming/pending/large.zip";
      const binding = { attachment_id: "att-9", node_id: "fake-node", path };
      const calls: AdmitCall[] = [];
      await withAdmission(admitting(
        { attachment_ids: ["att-9"], attachment_paths: [path], attachment_bindings: [binding] }, calls,
      ), async ({ sent, post }) => {
        const response = await post({ prompt: "hello", profile, attachmentPaths: [path], attachmentIds: ["att-9"] });

        expect(response.statusCode).toBe(201);
        expect(calls[0]!.input).toMatchObject({ nodeId: "fake-node", attachmentIds: ["att-9"], attachmentPaths: [path] });
        expect(sent[0]).toMatchObject({ attachment_paths: [path], attachment_ids: ["att-9"], attachment_bindings: [binding] });
        expect(sent[0]).not.toHaveProperty("attachmentPaths");
      });
    });

    it("omits empty id keys when a path has no alias", async () => {
      const path = "/incoming/pending/plain.txt";
      await withAdmission(admitting(
        { attachment_ids: [], attachment_paths: [path], attachment_bindings: [] },
      ), async ({ sent, post }) => {
        const response = await post({ prompt: "hello", profile, attachment_paths: [path] });

        expect(response.statusCode).toBe(201);
        expect(sent[0]!.attachment_paths).toEqual([path]);
        expect(sent[0]).not.toHaveProperty("attachment_ids");
        expect(sent[0]).not.toHaveProperty("attachment_bindings");
      });
    });

    it("maps an admission rejection to its status without creating a node command", async () => {
      const admit: Admit = async () => {
        throw Object.assign(new Error("Attachment not found"), { code: "ATTACHMENT_NOT_FOUND", statusCode: 404 });
      };
      await withAdmission(admit, async ({ sent, registry, post }) => {
        const createCommand = vi.spyOn(registry, "createCommand");
        const response = await post({ prompt: "hello", profile, attachment_ids: ["missing"] });

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: { code: "ATTACHMENT_NOT_FOUND", message: "Attachment not found" } });
        expect(createCommand).not.toHaveBeenCalled();
        expect(sent).toHaveLength(0);
      });
    });

    it("rejects externally supplied bindings before any admission", async () => {
      const calls: AdmitCall[] = [];
      await withAdmission(admitting(emptyAdmission, calls), async ({ sent, post }) => {
        for (const key of ["attachment_bindings", "attachmentBindings"]) {
          const response = await post({ prompt: "hello", profile, attachment_ids: ["att-1"], [key]: [] });
          expect(response.statusCode).toBe(400);
        }
        expect(calls).toHaveLength(0);
        expect(sent).toHaveLength(0);
      });
    });

    it("answers 503 for ids without an admission callback and leaves path-only input unchanged", async () => {
      await withAdmission(undefined, async ({ sent, post }) => {
        const unavailable = await post({ prompt: "hello", profile, attachment_ids: ["att-1"] });
        expect(unavailable.statusCode).toBe(503);
        expect(unavailable.json().error.code).toBe("ATTACHMENT_INPUT_UNAVAILABLE");
        expect(sent).toHaveLength(0);

        const legacy = await post({ prompt: "hello", profile, attachment_paths: ["/incoming/pending/plain.txt"] });
        expect(legacy.statusCode).toBe(201);
        expect(sent[0]!.attachment_paths).toEqual(["/incoming/pending/plain.txt"]);
      });
    });

    it("still requires a prompt for page-anchored creates that carry attachments", async () => {
      await withAdmission(admitting(
        { attachment_ids: ["att-1"], attachment_paths: [], attachment_bindings: [] },
      ), async ({ sent, post }) => {
        const response = await post({
          prompt: "", profile, attachment_ids: ["att-1"],
          pageAnchor: { pageId: "page-1", blockId: "block-1", expectedVersion: 1 },
        });

        expect(response.statusCode).toBe(400);
        expect(sent).toHaveLength(0);
      });
    });
  });

  it("keeps session command routes disabled on the default app", async () => {
    const app = createApp({ config });

    const createResponse = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: { prompt: "hello" },
    });
    const respondResponse = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/respond",
      payload: { request_id: "input-req-contract", answers: {} },
    });

    expect(createResponse.statusCode).toBe(404);
    expect(respondResponse.statusCode).toBe(404);
  });

  it("registers the auth-required session command routes when explicitly enabled", async () => {
    const { app } = createRoutedApp();

    expect(sessionCommandRouteAuthRequirements).toEqual({
      "POST /api/agent-profiles/{agent_id}/use": true,
      "POST /api/sessions": true,
      "POST /api/sessions/{session_id}/respond": true,
    });
    expect(
      fixtures.routeInventory.routes
        .filter((route) => route.name === "create_session" || route.name === "respond")
        .map((route) => [route.methods[0], route.path, route.authRequired]),
    ).toEqual([
      ["POST", "/api/sessions", true],
      ["POST", "/api/sessions/{session_id}/respond", true],
    ]);

    expect(await app.inject({ method: "GET", url: "/api/sessions" })).toMatchObject({
      statusCode: 404,
    });
    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/intervene",
        payload: { text: "not this phase" },
      }),
    ).toMatchObject({ statusCode: 404 });
  });

  it("accepts worktree actor attribution only through the internal service bearer", async () => {
    const { app } = createRoutedApp();

    const unauthorized = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: { prompt: "hello", worktree_id: "worktree-1", worktree_actor_session_id: "caller-1" },
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.json()).toMatchObject({
      error: { code: "WORKTREE_INTERNAL_AUTH_REQUIRED" },
    });

    const missingActor = await app.inject({
      method: "POST",
      url: "/api/sessions",
      headers: { authorization: `Bearer ${config.authBearerToken}` },
      payload: { prompt: "hello", worktree_id: "worktree-1" },
    });
    expect(missingActor.statusCode).toBe(400);
    expect(missingActor.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        message: "worktree_actor_session_id is required for worktree-bound sessions",
      },
    });

    await app.close();
  });

  it("preserves legacy whitespace-only prompts but rejects them for page-anchored creates", () =>
    withNodeApp({}, async ({ sent, post }) => {
      const legacy = await post(createBody({ prompt: "   " }));
      const anchored = await post(createBody({
        prompt: "   ",
        pageAnchor: { pageId: "page-a", blockId: "block-a", expectedVersion: 7 },
      }));

      expect(legacy.statusCode).toBe(201);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ prompt: "   " });
      expect(anchored.statusCode).toBe(400);
    }));

  it("denies a valid page anchor without page edit access before dispatch", () =>
    withNodeApp({ routes: { canEditPageAnchor: async (_request, pageId) => pageId === "editable" } },
      async ({ sent, post }) => {
        const anchor = { pageId: "view-only", blockId: "block-a", expectedVersion: 7 };
        const denied = await post(createBody({ pageAnchor: anchor }));
        expect(denied.statusCode).toBe(403);
        expect(sent).toHaveLength(0);
        const accepted = await post(createBody({ pageAnchor: { ...anchor, pageId: "editable" } }));
        expect(accepted.statusCode).toBe(201);
        expect(sent).toHaveLength(1);
      }));

  it("rejects malformed page anchors before dispatch", () =>
    withNodeApp({}, async ({ sent, post }) => {
      for (const pageAnchor of [
        { pageId: "page-a" },
        { pageId: "", blockId: "block-a", expectedVersion: 7 },
        { pageId: "   ", blockId: "block-a", expectedVersion: 7 },
        { pageId: "page-a", blockId: "", expectedVersion: 7 },
        { pageId: "page-a", blockId: "   ", expectedVersion: 7 },
      ]) {
        expect((await post(createBody({ pageAnchor }))).statusCode).toBe(400);
      }
      expect(sent).toHaveLength(0);
    }));

  it("returns 400 with the server availability reason before dispatching a blocked preset", async () => {
    const message = "Model preset 'claude-mike' is unavailable on node preset-node: 5h 사용량 제한";
    const requireAvailable = vi.fn(() => {
      throw new ModelPresetAvailabilityError("MODEL_PRESET_UNAVAILABLE", message);
    });
    await withNodeApp({
      registration: {
        type: "node_register",
        node_id: "preset-node",
        agents: [{ id: "agent-q", backend: "claude", default_preset: "claude-mike" }],
        supported_backends: ["claude"],
        model_presets: [{
          id: "claude-mike",
          label: "Claude - Mike",
          backend: "claude",
          available: true,
          usage_provider: "claude",
          usage_model_id: "mike",
        }],
      },
      routes: { modelPresetAvailability: { requireAvailable } },
    }, async ({ registry, post }) => {
      const response = await post({ prompt: "hello", nodeId: "preset-node", profile: "agent-q" });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: { code: "MODEL_PRESET_UNAVAILABLE", message } });
      expect(requireAvailable).toHaveBeenCalledWith("preset-node", "claude-mike");
      expect(registry.getStats().pendingCommands).toBe(0);
    });
  });

  describe("model preset fallbacks on create", () => {
    function withFallbackApp(
      chooseUsablePreset: ReturnType<typeof vi.fn>,
      run: (ctx: NodeCtx & { requireAvailable: ReturnType<typeof vi.fn> }) => Promise<void>,
    ): Promise<void> {
      const requireAvailable = vi.fn();
      // The real service reads availability through `this`; a detached call must fail here too.
      const modelPresetAvailability = {
        requireAvailable,
        choose: chooseUsablePreset,
        chooseUsablePreset(nodeId: string, candidateIds: readonly string[]): string {
          return this.choose(nodeId, candidateIds) as string;
        },
      };
      return withNodeApp({
        registration: {
          type: "node_register",
          node_id: "preset-node",
          agents: [{ id: "agent-q", backend: "claude", default_preset: "gemini-4-argon" }],
          supported_backends: ["claude"],
          model_presets: [
            { id: "gemini-4-argon", label: "Argon", backend: "claude", available: true },
            { id: "claude-sigma", label: "Opus", backend: "claude", available: true },
            { id: "codex-6.1-quebec", label: "Quebec", backend: "claude", available: true },
          ],
        },
        routes: { modelPresetAvailability },
      }, (ctx) => run({ ...ctx, requireAvailable }));
    }

    const fallbackBody = (extra: Record<string, unknown>) =>
      ({ prompt: "hello", nodeId: "preset-node", profile: "agent-q", model_preset: "gemini-4-argon", ...extra });

    it("selects the first usable fallback and forwards the declared order", () => {
      const chooseUsablePreset = vi.fn(() => "claude-sigma");
      return withFallbackApp(chooseUsablePreset, async ({ sent, requireAvailable, post }) => {
        const response = await post(fallbackBody({
          model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
          reasoningEffort: "high",
        }));

        expect(response.statusCode).toBe(201);
        expect(chooseUsablePreset).toHaveBeenCalledWith(
          "preset-node",
          ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"],
        );
        expect(requireAvailable).toHaveBeenCalledWith("preset-node", "claude-sigma");
        expect(sent[0]).toMatchObject({
          type: "create_session",
          model_preset: "claude-sigma",
          initial_model_preset: "gemini-4-argon",
          model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
        });
        expect(sent[0]).not.toHaveProperty("reasoningEffort");
      });
    });

    it("keeps the requested preset and reasoning effort when the primary is usable", () =>
      withFallbackApp(vi.fn(() => "gemini-4-argon"), async ({ sent, requireAvailable, post }) => {
        const response = await post(fallbackBody({ model_preset_fallbacks: ["claude-sigma"], reasoningEffort: "high" }));

        expect(response.statusCode).toBe(201);
        expect(requireAvailable).toHaveBeenCalledWith("preset-node", "gemini-4-argon");
        expect(sent[0]).toMatchObject({
          model_preset: "gemini-4-argon",
          initial_model_preset: "gemini-4-argon",
          model_preset_fallbacks: ["claude-sigma"],
          reasoningEffort: "high",
        });
      }));

    it("leaves the create unchanged when the fallback list is empty", () => {
      const chooseUsablePreset = vi.fn(() => "claude-sigma");
      return withFallbackApp(chooseUsablePreset, async ({ sent, post }) => {
        const response = await post(fallbackBody({ model_preset_fallbacks: [] }));

        expect(response.statusCode).toBe(201);
        expect(chooseUsablePreset).not.toHaveBeenCalled();
        expect(sent[0]).toMatchObject({ model_preset: "gemini-4-argon" });
        expect(sent[0]).not.toHaveProperty("initial_model_preset");
        expect(sent[0]).not.toHaveProperty("model_preset_fallbacks");
      });
    });

    it("rejects fallback entries that are not non-blank strings", async () => {
      for (const modelPresetFallbacks of [["claude-sigma", " "], "claude-sigma", ["claude-sigma", 7]]) {
        await withNodeApp({}, async ({ post }) => {
          const response = await post(createBody({ model_preset_fallbacks: modelPresetFallbacks }));
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ error: { code: "INVALID_REQUEST" } });
        });
      }
    });
  });

  it("converts POST /api/sessions body into a create_session node command and returns the Python response shape", () =>
    withNodeApp({}, async ({ sent, post }) => {
      const response = await post(createBody({
        folderId: "folder-1",
        agentSessionId: "client-selected-session",
        attachmentPaths: ["/incoming/pending/large.zip"],
      }));

      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({
        agentSessionId: sent[0]?.agentSessionId,
        nodeId: "fake-node",
        prompt: "hello",
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        type: "create_session",
        prompt: "hello",
        profile: "claude-agent-q",
        folderId: "folder-1",
        agentSessionId: expect.stringMatching(uuidV4),
        requestId: "route-create_session-1-1700000000000",
      });
      expect(sent[0]?.agentSessionId).not.toBe("client-selected-session");
      expect(sent[0]?.attachment_paths).toEqual(["/incoming/pending/large.zip"]);
      expect(sent[0]).not.toHaveProperty("attachmentPaths");
    }));

  it("preserves pageAnchor, client recovery id, and non-fatal worker warnings", () => {
    const recoveryId = "8c55c4d8-625b-4b1f-92ec-81dcb52ae453";
    return withNodeApp({
      reply: (message) => ({
        ...sessionCreated(message),
        warnings: [{ code: "PAGE_BINDING_PENDING", message: "Binding will retry." }],
      }),
    }, async ({ sent, post }) => {
      const response = await post(createBody({
        agentSessionId: recoveryId,
        pageAnchor: { pageId: "page-a", blockId: "block-a", expectedVersion: 7 },
      }));

      expect(sent[0]).toMatchObject({
        agentSessionId: recoveryId,
        pageAnchor: { pageId: "page-a", blockId: "block-a", expectedVersion: 7 },
      });
      expect(response.json()).toMatchObject({
        agentSessionId: recoveryId,
        warnings: [{ code: "PAGE_BINDING_PENDING", message: "Binding will retry." }],
      });
    });
  });

  it.each(named([
    {
      name: "rejects a create_session ack that changes the server-generated session id",
      reply: (message: Sent): Sent => ({ ...sessionCreated(message), agentSessionId: "different-session-id" }),
      payload: {},
      status: 503,
      check: (response: LightMyRequestResponse) => expect(response.json()).toEqual({
        error: {
          code: "SESSION_ID_MISMATCH",
          message: "create_session ack changed the server-generated agentSessionId",
        },
      }),
    },
    {
      // An unusable effort must be a meaningful input error, not the generic "node unavailable" 503.
      name: "maps a rejected effort to 422 while preserving the node code and message",
      reply: (message: Sent): Sent => ({
        type: "error",
        requestId: message.requestId,
        command_type: "create_session",
        code: "UNSUPPORTED_REASONING_EFFORT",
        message: 'Reasoning effort "ultra" is not supported by model preset "claude-sigma".',
      }),
      payload: { reasoningEffort: "ultra" },
      status: 422,
      check: (response: LightMyRequestResponse) => {
        expect(response.json().error.code).toBe("UNSUPPORTED_REASONING_EFFORT");
        expect(response.json().error.message).toContain("claude-sigma");
      },
    },
    {
      name: "keeps 503 for node failures that are not input errors",
      reply: (message: Sent): Sent => ({
        type: "error",
        requestId: message.requestId,
        command_type: "create_session",
        code: "SOMETHING_INTERNAL",
        message: "boom",
      }),
      payload: {},
      status: 503,
      check: () => undefined,
    },
  ]))("%s", (_name, { reply, payload, status, check }) =>
    withNodeApp({ reply }, async ({ post }) => {
      const response = await post(createBody(payload));
      expect(response.statusCode).toBe(status);
      check(response);
    }));

  it("reconciles a create_session timeout when the node session event appears", () =>
    withNodeApp({
      reply: () => null,
      onSend: (message, { registry, nodeId, connectionId }) => {
        setTimeout(() => {
          registry.receiveNodeMessage({ nodeId, connectionId }, {
            type: "session_created",
            session: { agent_session_id: message.agentSessionId, status: "running" },
          });
        }, 5);
      },
      routes: { timeoutMs: 1, createSessionReconcileTimeoutMs: 50 },
    }, async ({ post }) => {
      const response = await post(createBody());

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        agentSessionId: expect.stringMatching(uuidV4),
        nodeId: "fake-node",
        prompt: "hello",
      });
    }));

  describe("unanswered create durability reconciliation", () => {
    type Ids = { requestId: string; agentSessionId: string };
    const timedOutError = (ids: Ids, extra: Record<string, unknown> = {}) => ({
      error: {
        code: "NODE_COMMAND_TIMEOUT",
        message: `Command create_session timed out after 1ms (requestId=${ids.requestId})`,
        requestId: ids.requestId,
        agentSessionId: ids.agentSessionId,
        ...extra,
      },
    });
    const createdBody = (ids: Ids) => ({ agentSessionId: ids.agentSessionId, nodeId: "fake-node", prompt: "hello" });

    it.each(named([
      {
        name: "keeps NODE_COMMAND_TIMEOUT when the node session event is absent",
        disconnect: false,
        owner: undefined,
        check: (res: LightMyRequestResponse, ids: Ids) => {
          expect(res.statusCode).toBe(503);
          expect(res.json()).toEqual(timedOutError(ids));
        },
      },
      {
        name: "answers 201 when a timed-out create's durable row belongs to the target node",
        disconnect: false,
        owner: async () => "fake-node" as string | null,
        check: (res: LightMyRequestResponse, ids: Ids) => {
          expect(res.statusCode).toBe(201);
          expect(res.json()).toEqual(createdBody(ids));
        },
      },
      {
        name: "answers 201 when a disconnected create's durable row belongs to the target node",
        disconnect: true,
        owner: async () => "fake-node" as string | null,
        check: (res: LightMyRequestResponse, ids: Ids) => {
          expect(res.statusCode).toBe(201);
          expect(res.json()).toEqual(createdBody(ids));
        },
      },
      {
        name: "marks a timed-out create as not created when the durable row is absent",
        disconnect: false,
        owner: async () => null as string | null,
        check: (res: LightMyRequestResponse, ids: Ids) => {
          expect(res.statusCode).toBe(503);
          expect(res.json()).toEqual(timedOutError(ids, { created: false }));
        },
      },
      {
        name: "marks a disconnected create as not created when the durable row is absent",
        disconnect: true,
        owner: async () => null as string | null,
        check: (res: LightMyRequestResponse, ids: Ids) => {
          expect(res.statusCode).toBe(503);
          expect(res.json()).toMatchObject({
            error: { code: "NODE_COMMAND_REJECTED", agentSessionId: ids.agentSessionId, created: false },
          });
        },
      },
      {
        name: "omits created when the durable outcome lookup itself fails",
        disconnect: false,
        owner: async (): Promise<string | null> => { throw new Error("database unavailable"); },
        check: (res: LightMyRequestResponse, ids: Ids) => {
          expect(res.statusCode).toBe(503);
          const { error } = res.json() as { error: Record<string, unknown> };
          expect(error).toMatchObject({ code: "NODE_COMMAND_TIMEOUT", ...ids });
          expect(error).not.toHaveProperty("created");
        },
      },
    ]))("%s", (_name, { disconnect, owner, check }) => {
      const findSessionOwnerNodeId = owner === undefined ? undefined : vi.fn(owner);
      return withNodeApp({
        reply: () => null,
        onSend: disconnect
          ? (_message, { registry, nodeId, connectionId }) =>
            registry.disconnectNode(nodeId, { connectionId, reason: "socket closed" })
          : undefined,
        routes: {
          timeoutMs: disconnect ? 50 : 1,
          createSessionReconcileTimeoutMs: 0,
          ...(findSessionOwnerNodeId === undefined ? {} : { findSessionOwnerNodeId }),
        },
      }, async ({ sent, post }) => {
        const response = await post(createBody());
        const ids = { requestId: sent[0]!.requestId as string, agentSessionId: sent[0]!.agentSessionId as string };

        check(response, ids);
        if (findSessionOwnerNodeId !== undefined) {
          expect(findSessionOwnerNodeId).toHaveBeenCalledOnce();
          expect(findSessionOwnerNodeId).toHaveBeenCalledWith(ids.agentSessionId);
        }
      });
    });
  });

  describe("respond route", () => {
    const respondBody = { request_id: "input-req-contract", answers: {} };
    const withRespondApp = (
      reply: (message: Sent) => Sent,
      run: (ctx: NodeCtx) => Promise<void>,
    ) => withNodeApp({
      reply,
      beforeAttach: ({ registry }) => createExistingSession(registry),
    }, run);
    const postRespond = ({ app }: NodeCtx, payload: InjectOptions["payload"]) =>
      app.inject({ method: "POST", url: "/api/sessions/sess-contract/respond", payload });

    it.each([
      {
        label: "canonical request_id",
        payload: {
          request_id: upstream.outbound.respond.inputRequestId,
          requestId: "malicious-command-id",
          answers: upstream.outbound.respond.answers,
        },
        expectedInputRequestId: "input-req-contract",
      },
      {
        label: "legacy requestId",
        payload: { requestId: "legacy-input-request", answers: upstream.outbound.respond.answers },
        expectedInputRequestId: "legacy-input-request",
      },
    ])(
      "maps respond $label to inputRequestId without overriding command correlation",
      ({ payload, expectedInputRequestId }) => withRespondApp((message) => ({
        type: "respond_ack",
        requestId: message.requestId,
        status: "ok",
        inputRequestId: message.inputRequestId,
      }), async (ctx) => {
        const response = await postRespond(ctx, payload);

        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ status: "ok", inputRequestId: expectedInputRequestId });
        expect(ctx.sent[0]).toMatchObject({
          type: "respond",
          agentSessionId: "sess-contract",
          inputRequestId: expectedInputRequestId,
          answers: { choice: "yes" },
          requestId: "route-respond-2-1700000000000",
        });
        expect(ctx.sent[0]?.requestId).not.toBe(ctx.sent[0]?.inputRequestId);
        expect(ctx.sent[0]?.requestId).not.toBe(payload.requestId);
      }),
    );

    it.each([
      ["SESSION_NOT_FOUND", 404],
      ["SESSION_NOT_RUNNING", 409],
      ["REQUEST_NOT_PENDING", 422],
      ["INPUT_REQUEST_EXPIRED", 422],
      ["INPUT_REQUEST_ALREADY_RESPONDED", 422],
      ["INPUT_RESPONSE_NOT_SUPPORTED", 422],
    ] as const)("maps respond ack error code %s to Python-compatible HTTP status %i", (code, statusCode) =>
      withRespondApp((message) => ({
        type: "respond_ack",
        requestId: message.requestId,
        status: "error",
        code,
        message: `ack ${code}`,
        inputRequestId: message.inputRequestId,
      }), async (ctx) => {
        const response = await postRespond(ctx, respondBody);

        expect(response.statusCode).toBe(statusCode);
        expect(response.json()).toMatchObject({ error: { code, inputRequestId: "input-req-contract" } });
      }));
  });

  it("maps route and transport failures to HTTP status codes without pending leaks", async () => {
    const { app, registry, transports } = createRoutedApp();
    const postCreate = () => app.inject({ method: "POST", url: "/api/sessions", payload: { prompt: "hello" } });

    expect(await postCreate()).toMatchObject({ statusCode: 503 });

    const connectionId = registerNode(registry);
    expect(await postCreate()).toMatchObject({ statusCode: 503 });
    expect(registry.getConnectedNode("fake-node")).toMatchObject({ pendingCommandCount: 0 });

    transports.attach({
      nodeId: "fake-node",
      connectionId,
      transport: { send: () => { throw new Error("send failed"); } },
    });
    expect(await postCreate()).toMatchObject({ statusCode: 503 });
    expect(registry.getConnectedNode("fake-node")).toMatchObject({ pendingCommandCount: 0 });

    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/missing/respond",
        payload: { request_id: "input-req-contract", answers: {} },
      }),
    ).toMatchObject({ statusCode: 404 });
  });

  it("returns 400 for invalid route bodies", async () => {
    const { app } = createRoutedApp();
    const respondUrl = "/api/sessions/sess-contract/respond";

    for (const request of [
      { url: "/api/sessions", headers: { "content-type": "application/json" }, payload: "{" },
      { url: "/api/sessions", payload: ["not", "object"] },
      { url: "/api/sessions", payload: {} },
      { url: respondUrl, payload: { answers: {} } },
      { url: respondUrl, payload: { request_id: "input-req-contract", answers: [] } },
    ]) {
      expect(await app.inject({ method: "POST", ...request })).toMatchObject({ statusCode: 400 });
    }
  });

  it("can be registered directly on a Fastify instance for route-boundary tests", async () => {
    const { router, bridge } = createHarness();
    const app = createApp({ config });

    registerSessionCommandRoutes(app, { nodeCredentials: null, router, bridge });

    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions",
        payload: { prompt: "hello" },
      }),
    ).toMatchObject({ statusCode: 503 });
  });
});
