import { SessionCommandRouteError } from "../src/session/session_command_router.js";
import { describe, expect, it, vi } from "vitest";

import {
  InMemorySseReplayBroadcaster,
  PendingNodeCommandTimeoutError,
  SessionRouteNodeUnavailableError,
  SessionRouteSessionOwnerMissingError,
  SessionRouteSessionOwnerStaleError,
  createApp,
  createLiveAuthenticatedUserResolvers,
  createSessionReviewAcknowledgeFallback,
  loadContractFixtures,
  parseOrchServerConfig,
  registerSessionActionCommandRoutes,
  sessionActionCommandRouteAuthRequirements,
  type SessionStreamEvent,
} from "../src/index.js";
import { PendingNodeCommandRejectedError } from "../src/node/pending_commands.js";
import { ProfileUseDenied } from "../src/session/profile_use_access.js";
import { SERVICE_CALLER } from "../src/auth/service_caller.js";
import { createExternalInterventionDispatch } from "../src/external_access/external_input_service.js";
import { sessionMessageHandlers } from "../src/mcp/session_message_handlers.js";
import { isDirectHumanSessionInput } from "../src/session/session_action_command_routes.js";
import {
  createActionHarness,
  createHarnessCore,
} from "./session-action-command-test-helpers.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

const WORKTREE_BUSY_MESSAGE =
  "같은 워크트리를 다른 세션이 쓰는 중이라 이 세션을 깨우지 못했습니다. 메시지는 전달되지 않았습니다. 그 세션이 끝난 뒤 다시 보내세요.";
const WORKTREE_REMOVED_MESSAGE =
  "이 세션이 쓰던 워크트리가 정리되어 세션을 다시 깨울 수 없습니다. 메시지는 전달되지 않았습니다. 같은 일을 맡은 다른 세션에 보내거나 새 세션을 만들어 보내세요.";

describe("session action command HTTP route harness", () => {
  const fixtures = loadContractFixtures();

  it("keeps session action command routes disabled on the default app", async () => {
    const app = createApp({ config });

    for (const [url, payload] of [
      ["/api/sessions/sess-contract/intervene", { text: "hello" }],
      ["/api/sessions/sess-contract/message", { text: "hello" }],
      ["/api/sessions/sess-contract/interrupt", {}],
      ["/api/sessions/sess-contract/review/acknowledge", {}],
      ["/api/sessions/sess-contract/tool-approvals/approval-1/approve", {}],
      ["/api/sessions/sess-contract/tool-approvals/approval-1/reject", {}],
      ["/api/sessions/sess-contract/realtime/call", { offerSdp: "offer" }],
      ["/api/sessions/sess-contract/realtime/events", { event: { type: "ping" } }],
      [
        "/api/sessions/sess-contract/realtime/tool-approvals/approval-1/resolve",
        { decision: "approved" },
      ],
    ] as const) {
      expect(
        await app.inject({
          method: "POST",
          url,
          payload,
        }),
      ).toMatchObject({ statusCode: 404 });
    }

    await app.close();
  });

  it("registers Python auth contract rows for action routes", async () => {
    expect(sessionActionCommandRouteAuthRequirements).toEqual({
      "POST /api/sessions/:session_id/intervene": true,
      "POST /api/sessions/:session_id/message": true,
      "POST /api/sessions/:session_id/interrupt": true,
      "POST /api/sessions/:session_id/review/acknowledge": true,
      "POST /api/sessions/:session_id/tool-approvals/:approval_id/approve": true,
      "POST /api/sessions/:session_id/tool-approvals/:approval_id/reject": true,
      "POST /api/sessions/:session_id/realtime/call": true,
      "POST /api/sessions/:session_id/realtime/events": true,
      "POST /api/sessions/:session_id/realtime/tool-approvals/:approval_id/resolve": true,
    });

    const routeRows = fixtures.routeInventory.routes
      .filter((route) =>
        [
          "intervene",
          "deprecated_session_message",
          "interrupt_session",
          "approve_tool",
          "reject_tool",
          "create_realtime_call",
          "relay_realtime_event",
          "resolve_realtime_tool_approval",
        ].includes(route.name),
      )
      .map((route) => [route.order, route.methods[0], route.path, route.authRequired]);

    expect(routeRows).toEqual([
      [13, "POST", "/api/sessions/{session_id}/intervene", true],
      [14, "POST", "/api/sessions/{session_id}/message", true],
      [15, "POST", "/api/sessions/{session_id}/interrupt", true],
      [23, "POST", "/api/sessions/{session_id}/tool-approvals/{approval_id}/approve", true],
      [24, "POST", "/api/sessions/{session_id}/tool-approvals/{approval_id}/reject", true],
      [25, "POST", "/api/sessions/{session_id}/realtime/call", true],
      [26, "POST", "/api/sessions/{session_id}/realtime/events", true],
      [
        27,
        "POST",
        "/api/sessions/{session_id}/realtime/tool-approvals/{approval_id}/resolve",
        true,
      ],
    ]);
  });

  it.each(["BACKEND_ACCOUNT_USE_DENIED", "WORKER_ACCOUNT_SCOPE_UNSUPPORTED"] as const)(
    "returns MCP refusal %s without retrying", async code => {
      const { router, bridge } = createHarnessCore();
      const message = "Cannot run this session";
      const attempt = vi.spyOn(router, "routeExistingSessionPendingCommand")
        .mockRejectedValue(new SessionCommandRouteError({code, message}));
      const result = await sessionMessageHandlers.send_message_to_session(
        { sessionMessages: { router, bridge } } as never,
        { message: "continue", target_session_id: "target" },
        { principal: "internal", callerSessionId: null, nodeId: "local" } as never,
      );
      expect(result).toMatchObject({ isError: true, structuredContent: { code, error: message } });
      expect(attempt).toHaveBeenCalledTimes(1);
    },
  );

  it("authorizes external MCP messages and admitted external input as their verified owners", async () => {
    const { router, bridge } = createHarnessCore();
    const requireResumeProfile = vi.fn(async () => { throw new ProfileUseDenied("restricted"); });
    const commands = { router, bridge, requireResumeProfile };
    const result = await sessionMessageHandlers.send_message_to_session(
      { sessionMessages: commands } as never,
      { message: "continue", target_session_id: "target" },
      { principal: "external", callerSessionId: null, nodeId: "local",
        externalCaller: { source: "external", displayName: "External agent" },
        ownedAgent: { agentId: "agent", credentialId: "credential", ownerEmail: "mcp-owner@example.test" },
        callerInfo: { email: "display-only@example.test" } } as never,
    );
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "PROFILE_USE_DENIED" } });
    expect(requireResumeProfile).toHaveBeenLastCalledWith(SERVICE_CALLER, "target", null, "mcp-owner@example.test");

    const dispatch = createExternalInterventionDispatch(commands);
    expect(await dispatch("target", {
      text: "continue", caller_info: { issued_by: "grant-owner@example.test", email: "display-only@example.test" },
    })).toMatchObject({ status: 403 });
    expect(requireResumeProfile).toHaveBeenLastCalledWith(SERVICE_CALLER, "target", undefined, "grant-owner@example.test");
  });

  it("forwards a worktree-busy refusal through the session message tool", async () => {
    const { router, bridge } = createHarnessCore();
    vi.spyOn(router, "requireNodeForExistingSession").mockResolvedValue({} as never);
    vi.spyOn(router, "routeExistingSessionPendingCommand").mockImplementation(
      async (payload: unknown) => payload as never,
    );
    vi.spyOn(bridge, "sendPendingCommand").mockRejectedValue(new PendingNodeCommandRejectedError({
      commandType: "intervene",
      requestId: "req-1",
      message: "worktree busy",
      response: {
        type: "error", status: "error", code: "NODE_RESPONSE_REJECTED", message: "worktree busy",
        details: { reason: "worktree_busy", cell: "no_retry" },
      } as never,
    }));
    const repository = {
      register: vi.fn(async (params: { deliveryId: string }) => ({
        inserted: true,
        conflict: false,
        row: { delivery_id: params.deliveryId, state: "pending", aggregate_state: "pending" },
      })),
      claimAttemptForTarget: vi.fn(async (id: string, _target: string, token: string) => ({
        delivery_id: id, state: "claimed", attempt_token: token,
        payload_hash: "hash-1", attempt_count: 0,
      })),
      markUncertain: vi.fn(async () => null),
    };
    const result = await sessionMessageHandlers.send_message_to_session(
      { sessionMessages: { router, bridge, deliveryRepositoryProvider: async () => repository } } as never,
      { message: "continue", target_session_id: "target" },
      { principal: "internal", callerSessionId: "sender", nodeId: "local", callerInfo: { source: "agent" } } as never,
    );

    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: "WORKTREE_BUSY", error: WORKTREE_BUSY_MESSAGE },
    });
  });

  it("forwards a removed-worktree refusal through the session message tool", async () => {
    const { router, bridge } = createHarnessCore();
    const repository = {
      getSessionWorktreeState: vi.fn(async () => ({
        sessionStatus: "completed", worktreeId: "wt-1", worktreeState: "removed",
      })),
      register: vi.fn(),
    };
    const result = await sessionMessageHandlers.send_message_to_session(
      { sessionMessages: { router, bridge, deliveryRepositoryProvider: async () => repository } } as never,
      { message: "continue", target_session_id: "target" },
      { principal: "internal", callerSessionId: "sender", nodeId: "local", callerInfo: { source: "agent" } } as never,
    );

    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: "WORKTREE_REMOVED", error: WORKTREE_REMOVED_MESSAGE },
    });
    expect(repository.register).not.toHaveBeenCalled();
  });

  it("authorizes a completion relay using the verified child session", async () => {
    const harness = createActionHarness();
    const requireResumeProfile = vi.fn(async () => { throw new ProfileUseDenied("restricted"); });
    const resolveWorkerCompletionCaller = vi.fn()
      .mockResolvedValueOnce("verified-child")
      .mockResolvedValueOnce(null);
    const app = createApp({ config });
    registerSessionActionCommandRoutes(app, {
      router: harness.router, bridge: harness.bridge, isWorkerRelay: () => true,
      resolveWorkerCompletionCaller, requireResumeProfile,
    });
    try {
      const request = { method: "POST" as const, url: "/api/sessions/sess-contract/intervene",
        payload: { text: "Done", completion_source_session_id: "claimed-child" } };
      expect((await app.inject(request)).statusCode).toBe(403);
      expect(resolveWorkerCompletionCaller).toHaveBeenLastCalledWith(expect.anything(), "sess-contract", "claimed-child", undefined);
      expect(requireResumeProfile).toHaveBeenLastCalledWith(SERVICE_CALLER, "sess-contract", "verified-child", undefined);
      expect((await app.inject(request)).statusCode).toBe(403);
      expect(requireResumeProfile).toHaveBeenLastCalledWith(SERVICE_CALLER, "sess-contract", null, null);
      expect(harness.sent).toHaveLength(0);
    } finally {
      await app.close();
      await harness.app.close();
    }
  });

  it("normalizes intervene body and prevents command envelope override", async () => {
    const { app, sent } = createActionHarness();

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/intervene",
      payload: {
        type: "realtime_event",
        requestId: "malicious-command-id",
        fireAndForget: true,
        text: "look here",
        user: "operator",
        attachment_paths: ["/tmp/a.png"],
        contextItems: [{ type: "note", text: "extra" }],
        caller_info: { source: "browser", display_name: "새마음" },
        delivery_id: "delivery-1",
        delivery_intent: "completion_notification",
        source: "completion_notifier",
        completion_id: "completion-1",
        relation_key: "child_session:child-1:event-9",
        producer_terminal_revision: "event-9",
        parent_delivery_id: "delivery-parent",
        caller_turn_id: "turn-3",
        created_at: "2026-07-26T00:00:00.000Z",
        delivery_attempt_token: "completion:node-a",
        rate_limit_type: "five_hour",
        resets_at: "2026-09-26T03:12:00.000Z",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "ok", type: "intervene_ack" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      type: "intervene",
      requestId: "action-intervene-2-1700000000000",
      agentSessionId: "sess-contract",
      text: "look here",
      user: "operator",
      attachment_paths: ["/tmp/a.png"],
      extra_context_items: [{ type: "note", text: "extra" }],
      caller_info: { source: "browser", display_name: "새마음" },
      delivery_id: "delivery-1",
      delivery_intent: "completion_notification",
      source: "completion_notifier",
      completion_id: "completion-1",
      relation_key: "child_session:child-1:event-9",
      producer_terminal_revision: "event-9",
      parent_delivery_id: "delivery-parent",
      caller_turn_id: "turn-3",
      created_at: "2026-07-26T00:00:00.000Z",
      delivery_attempt_token: "completion:node-a",
      rate_limit_type: "five_hour",
      resets_at: "2026-09-26T03:12:00.000Z",
    });

    await app.close();
  });

  it.each(["browser", "soul-app"] as const)("notifies the card owner after a successful human %s intervention", async source => {
    const onHumanSessionInput = vi.fn(async () => undefined);
    const { app } = createActionHarness({ onHumanSessionInput });
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/intervene",
      payload: { text: "계속 진행해 주세요", caller_info: { source, user_id: "a@b" } },
    });
    expect(response.statusCode).toBe(200);
    expect(onHumanSessionInput).toHaveBeenCalledOnce();
    expect(onHumanSessionInput).toHaveBeenCalledWith("sess-contract", "계속 진행해 주세요", { source, user_id: "a@b" });
    await app.close();
  });

  it("does not treat a service bearer intervention as human input", async () => {
    const onHumanSessionInput = vi.fn(async () => undefined);
    const { resolveCallerInfo } = createLiveAuthenticatedUserResolvers({
      jwt: { issueToken: vi.fn(async () => ""), verifyToken: vi.fn(async () => null) },
      isServiceBearer: async request => request.headers.authorization === "Bearer test-token",
    });
    const { app, sent } = createActionHarness({ onHumanSessionInput, resolveCallerInfo });
    const response = await app.inject({
      method: "POST", url: "/api/sessions/sess-contract/intervene",
      headers: { authorization: "Bearer test-token", "user-agent": "python-httpx" },
      payload: { text: "[하니엘 점검 필요]" },
    });
    expect(response.statusCode).toBe(200);
    expect(sent[0]?.caller_info).toMatchObject({ source: "system" });
    expect(onHumanSessionInput).not.toHaveBeenCalled();
    await app.close();
  });

  it("does not notify for non-human or failed interventions and preserves successful ACK on callback failure", async () => {
    const onHumanSessionInput = vi.fn(async () => { throw new Error("card update failed"); });
    const normal = createActionHarness({ onHumanSessionInput });
    const response = await normal.app.inject({
      method: "POST", url: "/api/sessions/sess-contract/intervene",
      payload: { text: "계속 진행", caller_info: { source: "browser" } },
    });
    expect(response.statusCode).toBe(200);
    expect(onHumanSessionInput).toHaveBeenCalledOnce();
    const agent = await normal.app.inject({
      method: "POST", url: "/api/sessions/sess-contract/intervene",
      payload: { text: "agent message", caller_info: { source: "agent" } },
    });
    expect(agent.statusCode).toBe(200);
    expect(onHumanSessionInput).toHaveBeenCalledOnce();
    await normal.app.close();

    const failed = createActionHarness({ onHumanSessionInput, ackFor: () => ({
      type:"intervene_ack",status:"error",code:"SESSION_NOT_RUNNING",message:"session is not running",
    }) });
    const failedResponse = await failed.app.inject({
      method: "POST", url: "/api/sessions/sess-contract/intervene",
      payload: { text: "보내지 못함", caller_info: { source: "browser" } },
    });
    expect(failedResponse.statusCode).toBeGreaterThanOrEqual(400);
    expect(onHumanSessionInput).toHaveBeenCalledOnce();
    await failed.app.close();
  });

  it("returns an unknown verdict without retrying when intervene exceeds the node deadline", async () => {
    const sendPendingCommand = vi.fn(async () => {
      throw new PendingNodeCommandTimeoutError({
        commandType: "intervene",
        requestId: "intervene-timeout-1",
        timeoutMs: 30_000,
      });
    });
    const { app } = createActionHarness({
      bridgeOverride: { sendPendingCommand },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/intervene",
      payload: { text: "do not duplicate" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      type: "intervene_ack",
      requestId: "intervene-timeout-1",
      status: "ok",
      outcome: "unknown",
      agentSessionId: "sess-contract",
      delivered: null,
      consumeWhen: null,
      reason: "verdict_unknown",
    });
    expect(sendPendingCommand).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("persists an intervention before node routing and accepts recovery when the owner is offline", async () => {
    const { router, bridge } = createHarnessCore({
      findSessionOwnerNodeId: async () => "node-offline",
    });
    const route = vi.spyOn(router, "routeExistingSessionPendingCommand");
    const register = vi.fn(async (params: Record<string, unknown>) => ({
      inserted: true,
      conflict: false,
      row: {
        delivery_id: params.deliveryId,
        state: "pending",
        aggregate_state: "pending",
      },
    }));
    const app = createApp({ config });
    registerSessionActionCommandRoutes(app, {
      router,
      bridge,
      deliveryRepositoryProvider: async () => ({ register }),
    } as Parameters<typeof registerSessionActionCommandRoutes>[1] & {
      deliveryRepositoryProvider: () => Promise<{ register: typeof register }>;
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-offline/intervene",
      payload: {
        text: "continue after restart",
        user: "operator",
        delivery_id: "77777777-7777-4777-8777-777777777777",
        delivery_intent: "human_live_steer",
        source: "browser",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      type: "intervene_ack",
      status: "ok",
      outcome: "queued",
      agentSessionId: "sess-offline",
      deliveryId: "77777777-7777-4777-8777-777777777777",
      delivered: false,
      consumeWhen: "next_turn",
    });
    expect(register).toHaveBeenCalledWith(expect.objectContaining({
      deliveryId: "77777777-7777-4777-8777-777777777777",
      targetSessionId: "sess-offline",
      relationKey:
        "user_message:sess-offline:77777777-7777-4777-8777-777777777777",
      completionId: "message:77777777-7777-4777-8777-777777777777",
      intent: "human_live_steer",
      source: "browser",
      payloadHash: expect.any(String),
      payload: expect.objectContaining({
        text: "continue after restart",
        user: "operator",
      }),
    }));
    expect(register.mock.invocationCallOrder[0]).toBeLessThan(
      route.mock.invocationCallOrder[0]!,
    );
    await app.close();
  });

  it("keeps an admitted intervention queued for recovery after any routing failure", async () => {
    const { router, bridge } = createHarnessCore();
    vi.spyOn(router, "routeExistingSessionPendingCommand").mockRejectedValue(
      new Error("unexpected route failure"),
    );
    const register = vi.fn(async (params: Record<string, unknown>) => ({
      inserted: true,
      conflict: false,
      row: {
        delivery_id: params.deliveryId,
        state: "pending",
        aggregate_state: "pending",
      },
    }));
    const app = createApp({ config });
    registerSessionActionCommandRoutes(app, {
      router,
      bridge,
      deliveryRepositoryProvider: async () => ({ register }),
    } as Parameters<typeof registerSessionActionCommandRoutes>[1] & {
      deliveryRepositoryProvider: () => Promise<{ register: typeof register }>;
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-route-failure/intervene",
      payload: {
        text: "keep this durable",
        user: "operator",
        delivery_id: "88888888-8888-4888-8888-888888888888",
        delivery_intent: "human_live_steer",
        source: "browser",
      },
    });

    expect(register).toHaveBeenCalledTimes(1);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      type: "intervene_ack",
      status: "ok",
      outcome: "queued",
      agentSessionId: "sess-route-failure",
      deliveryId: "88888888-8888-4888-8888-888888888888",
      delivered: false,
      consumeWhen: "next_turn",
    });
    await app.close();
  });

  it("preserves the owning node's delivered intervention verdict", async () => {
    const { app } = createActionHarness({
      ackFor: (message) => message.type === "intervene"
        ? { delivered: true, outcome: "delivered" }
        : {},
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/intervene",
      payload: { text: "steer once" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      type: "intervene_ack",
      status: "ok",
      outcome: "delivered",
      delivered: true,
    });
    await app.close();
  });

  it("resolves caller_info per intervention across user → relay → user", async () => {
    const browserCaller = {
      source: "browser",
      display_name: "새마음",
      user_id: "operator@example.com",
      avatar_url: "https://example.test/user.png",
    };
    const relayCaller = {
      source: "agent",
      display_name: "라온빈 (codex)",
      user_id: "agent-q_codex",
      agent_id: "agent-q_codex",
      agent_node: "node-m",
    };
    const resolveCallerInfo = vi.fn(
      async (
        _request,
        bodyCallerInfo: Record<string, unknown> | undefined,
        _targetSessionId: string,
      ) =>
        bodyCallerInfo ?? browserCaller,
    );
    const { app, sent } = createActionHarness({ resolveCallerInfo });

    for (const payload of [
      { text: "첫 사용자 메시지", user: "dashboard" },
      { text: "피위임자 완료 보고", user: "agent", caller_info: relayCaller },
      { text: "둘째 사용자 메시지", user: "dashboard" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/intervene",
        payload,
      });
      expect(response.statusCode).toBe(200);
    }

    expect(resolveCallerInfo).toHaveBeenCalledTimes(3);
    expect(resolveCallerInfo.mock.calls.map((call) => call[2])).toEqual([
      "sess-contract",
      "sess-contract",
      "sess-contract",
    ]);
    expect(sent.map((message) => message.caller_info)).toEqual([
      browserCaller,
      relayCaller,
      browserCaller,
    ]);

    await app.close();
  });

  it("returns deprecated 410 envelope for singular message without sending a node command", async () => {
    const { app, sent } = createActionHarness();

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/message",
      payload: { text: "stale client" },
    });

    expect(response.statusCode).toBe(410);
    expect(response.headers["x-soulstream-deprecated-path"]).toBe(
      "/api/sessions/sess-contract/message",
    );
    expect(response.headers["x-soulstream-replacement-path"]).toBe(
      "/api/sessions/sess-contract/intervene",
    );
    expect(response.headers["x-soulstream-desktop-action"]).toBe("hard-reload");
    expect(response.json()).toMatchObject({
      error: {
        code: "DEPRECATED_API_PATH",
        deprecatedPath: "/api/sessions/sess-contract/message",
        replacementPath: "/api/sessions/sess-contract/intervene",
        replacementMethod: "POST",
      },
    });
    expect(sent).toEqual([]);

    await app.close();
  });

  it("maps interrupt command and ack errors to Python-compatible statuses", async () => {
    const cases = [
      ["SESSION_NOT_FOUND", 404],
      ["SESSION_NOT_RUNNING", 409],
      ["INTERRUPT_NOT_SUPPORTED", 422],
    ] as const;

    for (const [code, statusCode] of cases) {
      const { app, sent } = createActionHarness({
        ackFor: () => ({
          type: "interrupt_session_ack",
          status: "error",
          code,
          message: `interrupt ${code}`,
        }),
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/interrupt",
      });

      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({
        error: { code, message: `interrupt ${code}` },
      });
      expect(sent[0]).toMatchObject({
        type: "interrupt_session",
        agentSessionId: "sess-contract",
      });

      await app.close();
    }
  });

  it("routes review acknowledge and maps domain errors explicitly", async () => {
    const fallback = {
      acknowledgeSessionReview: vi.fn(async () => ({
        type: "acknowledge_session_review_ack",
        status: "ok",
      })),
    };
    const success = createActionHarness({
      reviewAcknowledgeFallback: fallback,
    });
    const ok = await success.app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/review/acknowledge",
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      status: "ok",
      reviewState: "acknowledged",
      changed: true,
    });
    expect(success.sent[0]).toMatchObject({
      type: "acknowledge_session_review",
      agentSessionId: "sess-contract",
    });
    expect(fallback.acknowledgeSessionReview).not.toHaveBeenCalled();
    await success.app.close();

    for (const [code, statusCode] of [
      ["SESSION_NOT_FOUND", 404],
      ["REVIEW_NOT_REQUIRED", 409],
      ["REVIEW_NOT_PENDING", 409],
    ] as const) {
      const failure = createActionHarness({
        ackFor: () => ({
          type: "acknowledge_session_review_ack",
          status: "error",
          code,
          message: code,
        }),
      });
      const response = await failure.app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/review/acknowledge",
      });
      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({ error: { code } });
      await failure.app.close();
    }
  });

  it.each([
    [
      "missing owner",
      new SessionRouteSessionOwnerMissingError("sess-fallback"),
    ],
    [
      "stale owner",
      new SessionRouteSessionOwnerStaleError({
        agentSessionId: "sess-fallback",
        nodeId: "node-stale",
      }),
    ],
    [
      "unavailable node",
      new SessionRouteNodeUnavailableError({
        agentSessionId: "sess-fallback",
        nodeId: "node-offline",
      }),
    ],
  ])(
    "falls back to the durable review transition and broadcasts for %s",
    async (_label, routeError) => {
      const { router, bridge } = createHarnessCore();
      vi.spyOn(router, "routeExistingSessionPendingCommand").mockImplementation(
        () => {
          throw routeError;
        },
      );
      const acknowledgeSessionReview = vi.fn(async () => ({
        outcome: "acknowledged" as const,
        session: {
          agentSessionId: "sess-fallback",
          status: "completed",
          reviewRequired: true,
          reviewState: "acknowledged",
        },
      }));
      const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>({
        instanceId: "review-fallback-test",
      });
      const app = createApp({ config });
      registerSessionActionCommandRoutes(app, {
        router,
        bridge,
        reviewAcknowledgeFallback: createSessionReviewAcknowledgeFallback({
          repository: { acknowledgeSessionReview },
          broadcaster,
        }),
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/sessions/sess-fallback/review/acknowledge",
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        type: "acknowledge_session_review_ack",
        status: "ok",
        agentSessionId: "sess-fallback",
        reviewState: "acknowledged",
        changed: true,
      });
      expect(acknowledgeSessionReview).toHaveBeenCalledWith("sess-fallback");
      expect(broadcaster.bufferedEvents).toHaveLength(1);
      expect(broadcaster.bufferedEvents[0]?.payload).toEqual({
        type: "session_updated",
        agent_session_id: "sess-fallback",
        status: "completed",
        review_required: true,
        review_state: "acknowledged",
      });

      await app.close();
    },
  );

  it("rebroadcasts the durable row when a fallback retry is already acknowledged", async () => {
    const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>();
    const fallback = createSessionReviewAcknowledgeFallback({
      repository: {
        acknowledgeSessionReview: vi.fn(async () => ({
          outcome: "already_acknowledged" as const,
          session: {
            agentSessionId: "sess-retry",
            reviewState: "acknowledged",
          },
        })),
      },
      broadcaster,
    });

    await expect(
      fallback.acknowledgeSessionReview("sess-retry"),
    ).resolves.toMatchObject({
      status: "ok",
      changed: false,
      reviewState: "acknowledged",
    });
    expect(broadcaster.bufferedEvents[0]?.payload).toEqual({
      type: "session_updated",
      agent_session_id: "sess-retry",
      review_state: "acknowledged",
    });
  });

  it.each([
    [
      "missing transport",
      { attachTransport: false },
      "TRANSPORT_MISSING",
    ],
    [
      "command timeout",
      {
        bridgeOverride: {
          sendPendingCommand: async () => {
            throw new PendingNodeCommandTimeoutError({
              commandType: "acknowledge_session_review",
              requestId: "review-timeout",
              timeoutMs: 5,
            });
          },
        },
      },
      "NODE_COMMAND_TIMEOUT",
    ],
  ] as const)("does not use the durable fallback for %s", async (_label, harnessOptions, code) => {
    const fallback = {
      acknowledgeSessionReview: vi.fn(async () => ({
        type: "acknowledge_session_review_ack" as const,
        status: "ok" as const,
      })),
    };
    const harness = createActionHarness({
      ...harnessOptions,
      reviewAcknowledgeFallback: fallback,
    });

    const response = await harness.app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/review/acknowledge",
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code } });
    expect(fallback.acknowledgeSessionReview).not.toHaveBeenCalled();
    await harness.app.close();
  });

  it("fails explicitly when a durable acknowledgement has no DB session row", async () => {
    const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>();
    const fallback = createSessionReviewAcknowledgeFallback({
      repository: {
        acknowledgeSessionReview: vi.fn(async () => ({
          outcome: "acknowledged" as const,
          session: null,
        })),
      },
      broadcaster,
    });

    await expect(fallback.acknowledgeSessionReview("sess-missing-row"))
      .rejects.toThrow("Durably acknowledged session is missing from DB: sess-missing-row");
    expect(broadcaster.bufferedEvents).toHaveLength(0);
  });

  it.each([
    ["not_found", 404, "SESSION_NOT_FOUND"],
    ["not_required", 409, "REVIEW_NOT_REQUIRED"],
    ["not_pending", 409, "REVIEW_NOT_PENDING"],
  ] as const)(
    "keeps fallback outcome %s on the existing HTTP contract",
    async (outcome, statusCode, code) => {
      const { router, bridge } = createHarnessCore();
      vi.spyOn(router, "routeExistingSessionPendingCommand").mockImplementation(
        () => {
          throw new SessionRouteSessionOwnerMissingError("sess-invalid");
        },
      );
      const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>();
      const app = createApp({ config });
      registerSessionActionCommandRoutes(app, {
        router,
        bridge,
        reviewAcknowledgeFallback: createSessionReviewAcknowledgeFallback({
          repository: {
            acknowledgeSessionReview: vi.fn(async () => ({
              outcome,
              session: null,
            })),
          },
          broadcaster,
        }),
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/sessions/sess-invalid/review/acknowledge",
      });

      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({ error: { code } });
      expect(broadcaster.bufferedEvents).toHaveLength(0);
      await app.close();
    },
  );

  it("sends tool approval approve/reject payloads and preserves approvalId on errors", async () => {
    const { app, sent } = createActionHarness({
      ackFor: (message) =>
        message.type === "reject_tool"
          ? {
              type: "tool_approval_ack",
              status: "error",
              code: "TOOL_APPROVAL_ALREADY_RESOLVED",
              message: "already resolved",
              approvalId: message.approvalId,
            }
          : {
              type: "tool_approval_ack",
              status: "ok",
              approvalId: message.approvalId,
              decision: "approved",
            },
    });

    const approve = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/tool-approvals/approval-1/approve",
      payload: { message: "yes", alwaysApprove: true },
    });
    const reject = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/tool-approvals/approval-1/reject",
      payload: { message: "no", alwaysReject: true },
    });

    expect(approve.statusCode).toBe(200);
    expect(reject.statusCode).toBe(422);
    expect(reject.json()).toMatchObject({
      error: {
        code: "TOOL_APPROVAL_ALREADY_RESOLVED",
        approvalId: "approval-1",
      },
    });
    expect(sent).toEqual([
      expect.objectContaining({
        type: "approve_tool",
        agentSessionId: "sess-contract",
        approvalId: "approval-1",
        message: "yes",
        alwaysApprove: true,
      }),
      expect.objectContaining({
        type: "reject_tool",
        agentSessionId: "sess-contract",
        approvalId: "approval-1",
        message: "no",
        alwaysReject: true,
      }),
    ]);

    await app.close();
  });

  it("sends realtime call/events/approval payloads without forwarding secret-like call body keys", async () => {
    const { app, sent } = createActionHarness({
      ackFor: (message) => ({
        type:
          message.type === "realtime_create_call"
            ? "realtime_call_created"
            : message.type === "realtime_event"
              ? "realtime_event_ack"
              : "realtime_tool_approval_ack",
        status: "ok",
        agentSessionId: message.agentSessionId,
        approvalId: message.approvalId,
        decision: message.decision,
      }),
    });

    const call = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/realtime/call",
      payload: {
        offer_sdp: "offer-sdp",
        model: "gpt-realtime",
        voice: "alloy",
        instructions: "be brief",
        apiKey: "secret",
        providerApiKey: "secret",
        OPENAI_API_KEY: "secret",
      },
    });
    const event = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/realtime/events",
      payload: { event: { type: "input_audio_buffer.commit" }, callId: "call-1" },
    });
    const approval = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/realtime/tool-approvals/approval-rt/resolve",
      payload: {
        decision: "approved",
        message: "voice ok",
        source: "voice",
        callId: "call-1",
      },
    });

    expect(call.statusCode).toBe(200);
    expect(event.statusCode).toBe(200);
    expect(approval.statusCode).toBe(200);
    expect(sent[0]).toEqual({
      type: "realtime_create_call",
      requestId: "action-realtime_create_call-2-1700000000000",
      agentSessionId: "sess-contract",
      offerSdp: "offer-sdp",
      model: "gpt-realtime",
      voice: "alloy",
      instructions: "be brief",
    });
    expect(sent[0]).not.toHaveProperty("apiKey");
    expect(sent[0]).not.toHaveProperty("providerApiKey");
    expect(sent[0]).not.toHaveProperty("OPENAI_API_KEY");
    expect(sent[1]).toMatchObject({
      type: "realtime_event",
      agentSessionId: "sess-contract",
      event: { type: "input_audio_buffer.commit" },
      callId: "call-1",
    });
    expect(sent[2]).toMatchObject({
      type: "realtime_resolve_tool_approval",
      agentSessionId: "sess-contract",
      approvalId: "approval-rt",
      decision: "approved",
      message: "voice ok",
      source: "voice",
      callId: "call-1",
    });

    await app.close();
  });

  it("maps realtime ack status error to a 422 code/message envelope", async () => {
    const { app } = createActionHarness({
      ackFor: () => ({
        type: "realtime_tool_approval_ack",
        status: "error",
        code: "REALTIME_ERROR",
        message: "no call",
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-contract/realtime/tool-approvals/approval-rt/resolve",
      payload: { decision: "rejected" },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: { code: "REALTIME_ERROR", message: "no call" },
    });

    await app.close();
  });

  it("maps owner, transport, stale owner, and timeout failures consistently", async () => {
    const missingOwner = createActionHarness({ createSession: false });
    expect(
      await missingOwner.app.inject({
        method: "POST",
        url: "/api/sessions/missing/intervene",
        payload: { text: "hello" },
      }),
    ).toMatchObject({ statusCode: 404 });
    await missingOwner.app.close();

    const missingTransport = createActionHarness({ attachTransport: false });
    expect(
      await missingTransport.app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/intervene",
        payload: { text: "hello" },
      }),
    ).toMatchObject({ statusCode: 503 });
    expect(missingTransport.registry.getConnectedNode("fake-node")).toMatchObject({
      pendingCommandCount: 0,
    });
    await missingTransport.app.close();

    const staleOwner = createActionHarness();
    staleOwner.registry.disconnectNode("fake-node", {
      connectionId: staleOwner.connectionId,
      reason: "test",
    });
    expect(
      await staleOwner.app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/intervene",
        payload: { text: "hello" },
      }),
    ).toMatchObject({ statusCode: 503 });
    await staleOwner.app.close();

    const timeout = createActionHarness({
      bridgeOverride: {
        sendPendingCommand: async () => {
          throw new PendingNodeCommandTimeoutError({
            commandType: "interrupt_session",
            requestId: "timeout-1",
            timeoutMs: 5,
          });
        },
      },
    });
    expect(
      await timeout.app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/interrupt",
      }),
    ).toMatchObject({ statusCode: 503 });
    await timeout.app.close();
  });

  it("returns 400 for invalid action route bodies", async () => {
    const { app } = createActionHarness();

    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/intervene",
        payload: {},
      }),
    ).toMatchObject({ statusCode: 400 });
    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/realtime/call",
        payload: { model: "missing offer" },
      }),
    ).toMatchObject({ statusCode: 400 });
    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/realtime/events",
        payload: { event: "not object" },
      }),
    ).toMatchObject({ statusCode: 400 });
    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/sess-contract/realtime/tool-approvals/approval-rt/resolve",
        payload: { decision: "maybe" },
      }),
    ).toMatchObject({ statusCode: 400 });

    await app.close();
  });

  it("can be registered directly on a Fastify instance for route-boundary tests", async () => {
    const { router, bridge } = createHarnessCore();
    const app = createApp({ config });

    registerSessionActionCommandRoutes(app, { router, bridge });

    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/missing/intervene",
        payload: { text: "hello" },
      }),
    ).toMatchObject({ statusCode: 404 });

    await app.close();
  });
});

it.each([
  [{ source: 'browser', user_id: 'a@b' }, true],
  [{ source: 'soul-app', user_id: 'a@b' }, true],
  [{ source: 'browser' }, false],
  [{ source: 'agent', user_id: 'agent-s-pas' }, false],
  [{ source: 'system' }, false],
  [{ source: 'browser', user_id: '' }, false],
])('classifies direct input %j as %s', (callerInfo, expected) => {
  expect(isDirectHumanSessionInput(callerInfo)).toBe(expected);
});

describe("pre-claimed intervention delivery", () => {
  const deliveryId = "55555555-5555-4555-8555-555555555555";
  const resumeRejected = () =>
    new PendingNodeCommandRejectedError({
      commandType: "intervene",
      requestId: "req-1",
      message: "resume unavailable",
      response: {
        type: "error", status: "error", code: "RESUME_REJECTED", message: "resume unavailable",
      } as never,
    });
  const worktreeBusyRejected = () =>
    new PendingNodeCommandRejectedError({
      commandType: "intervene",
      requestId: "req-1",
      message: "worktree busy",
      response: {
        type: "error", status: "error", code: "NODE_RESPONSE_REJECTED", message: "worktree busy",
        details: { reason: "worktree_busy", cell: "no_retry" },
      } as never,
    });

  function makeApp(
    nodeResponse: () => Promise<unknown>,
    repositoryExtra: Record<string, unknown> = {},
  ) {
    const { router, bridge } = createHarnessCore();
    const commands: Array<Record<string, unknown>> = [];
    vi.spyOn(router, "requireNodeForExistingSession").mockResolvedValue({} as never);
    vi.spyOn(router, "routeExistingSessionPendingCommand").mockImplementation(
      async (payload: unknown) => {
        commands.push(payload as Record<string, unknown>);
        return payload as never;
      },
    );
    vi.spyOn(bridge, "sendPendingCommand").mockImplementation(nodeResponse as never);
    const repository = {
      register: vi.fn(async (params: { deliveryId: string }) => ({
        inserted: true,
        conflict: false,
        row: { delivery_id: params.deliveryId, state: "pending", aggregate_state: "pending" },
      })),
      claimAttemptForTarget: vi.fn(async (id: string, _target: string, token: string) => ({
        delivery_id: id, state: "claimed", attempt_token: token,
        payload_hash: "hash-1", attempt_count: 0,
      })),
      beginDispatch: vi.fn(async () => ({ state: "dispatching" })),
      markQueued: vi.fn(async () => ({ state: "queued" })),
      markRunnerHandoff: vi.fn(async () => 1),
      markUncertain: vi.fn(async () => null),
      ...repositoryExtra,
    };
    const onSessionDeliveryFailed = vi.fn();
    const app = createApp({ config });
    registerSessionActionCommandRoutes(app, {
      router,
      bridge,
      deliveryRepositoryProvider: async () => repository,
      onSessionDeliveryFailed,
    } as never);
    const intervene = (extra: Record<string, unknown> = {}) => app.inject({
      method: "POST",
      url: "/api/sessions/sess-pre/intervene",
      payload: { text: "steer", user: "operator", delivery_id: deliveryId, ...extra },
    });
    return { app, repository, commands, onSessionDeliveryFailed, intervene, router, bridge };
  }

  it("sends the claim with the command and records the deferred ledger result", async () => {
    const { app, repository, commands, intervene } = makeApp(async () => ({
      type: "intervene_ack", status: "ok", outcome: "delivered", delivered: true,
      deliveryLedgerDeferred: true,
    }));

    const response = await intervene();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      type: "intervene_ack", status: "ok", outcome: "delivered", delivered: true, deliveryId,
    });
    const token = repository.claimAttemptForTarget.mock.calls[0]![2];
    expect(token).toMatch(/^orch:/);
    expect(commands[0]).toMatchObject({
      delivery_pre_dispatched: true,
      delivery_attempt_token: token,
      delivery_payload_hash: "hash-1",
      delivery_attempt_count: 0,
    });
    expect(commands[0]).not.toHaveProperty("ack_mode");
    expect(repository.beginDispatch).toHaveBeenCalledWith(deliveryId, token);
    expect(repository.markQueued).toHaveBeenCalledWith(deliveryId, token);
    expect(repository.markRunnerHandoff).toHaveBeenCalledWith([deliveryId]);
    await app.close();
  });

  it("reports a detached account refusal once for the rejected delivery", async () => {
    const { app, onSessionDeliveryFailed, intervene } = makeApp(async () => {
      throw new SessionCommandRouteError({code:"BACKEND_ACCOUNT_USE_DENIED", message:"No shared Claude account"});
    });
    try {
      expect((await intervene({ ack_mode:"durable" })).statusCode).toBe(200);
      await vi.waitFor(() => expect(onSessionDeliveryFailed).toHaveBeenCalledTimes(1));
      expect(onSessionDeliveryFailed).toHaveBeenCalledWith({
        agentSessionId:"sess-pre", deliveryId, reason:"RESUME_REJECTED: No shared Claude account",
      });
    } finally {
      await app.close();
    }
  });

  it("answers a durable ack before the node does and reports a later resume rejection", async () => {
    let rejectNode!: (error: Error) => void;
    const { app, repository, onSessionDeliveryFailed, intervene } = makeApp(
      () => new Promise((_resolve, reject) => { rejectNode = reject; }),
    );

    const response = await intervene({ ack_mode: "durable" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      type: "intervene_ack", status: "ok", outcome: "queued", agentSessionId: "sess-pre",
      deliveryId, delivered: false, consumeWhen: "next_turn", reason: "durable_accepted",
    });
    expect(onSessionDeliveryFailed).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(rejectNode).toBeTypeOf("function"));
    rejectNode(resumeRejected());

    await vi.waitFor(() => expect(onSessionDeliveryFailed).toHaveBeenCalledTimes(1));
    expect(onSessionDeliveryFailed).toHaveBeenCalledWith({
      agentSessionId: "sess-pre",
      deliveryId,
      reason: "RESUME_REJECTED: resume unavailable",
    });
    expect(repository.markUncertain).toHaveBeenCalledWith(
      deliveryId,
      repository.claimAttemptForTarget.mock.calls[0]![2],
      "RESUME_REJECTED: resume unavailable",
    );
    await app.close();
  });

  it("keeps the synchronous 422 for a resume rejection without ack_mode", async () => {
    const { app, repository, intervene } = makeApp(async () => { throw resumeRejected(); });

    const response = await intervene();

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: { code: "RESUME_REJECTED", message: "resume unavailable" },
    });
    expect(repository.markUncertain).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("answers 422 WORKTREE_BUSY and closes the ledger when an agent message hits a busy worktree", async () => {
    const { app, repository, intervene } = makeApp(async () => { throw worktreeBusyRejected(); });

    const response = await intervene({ caller_info: { source: "agent", caller_session_id: "sender" } });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: { code: "WORKTREE_BUSY", message: WORKTREE_BUSY_MESSAGE },
    });
    expect(repository.markUncertain).toHaveBeenCalledWith(
      deliveryId,
      repository.claimAttemptForTarget.mock.calls[0]![2],
      `RESUME_REJECTED: ${WORKTREE_BUSY_MESSAGE}`,
    );
    await app.close();
  });

  it("keeps the queued 200 for a system notification rejected for a busy worktree", async () => {
    const { app, repository, intervene } = makeApp(async () => { throw worktreeBusyRejected(); });

    const response = await intervene({ caller_info: { source: "system" } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      outcome: "queued",
      delivered: false,
      reason: "next_turn_required",
    });
    expect(repository.markUncertain).not.toHaveBeenCalled();
    await app.close();
  });

  it("answers 422 WORKTREE_REMOVED without touching the ledger or node for a removed worktree", async () => {
    const getSessionWorktreeState = vi.fn(async () => ({
      sessionStatus: "completed", worktreeId: "wt-1", worktreeState: "removed",
    }));
    const { app, repository, commands, router, bridge, intervene } = makeApp(
      async () => ({
        type: "intervene_ack", status: "ok", outcome: "delivered", delivered: true,
        deliveryLedgerDeferred: true,
      }),
      { getSessionWorktreeState },
    );

    const response = await intervene();

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: { code: "WORKTREE_REMOVED", message: WORKTREE_REMOVED_MESSAGE },
    });
    expect(getSessionWorktreeState).toHaveBeenCalledWith("sess-pre");
    expect(repository.register).not.toHaveBeenCalled();
    expect(router.requireNodeForExistingSession).not.toHaveBeenCalled();
    expect(bridge.sendPendingCommand).not.toHaveBeenCalled();
    expect(commands).toHaveLength(0);
    await app.close();
  });

  it("keeps processing an automatic notification for a session whose worktree was removed", async () => {
    const { app, repository, commands, intervene } = makeApp(
      async () => ({
        type: "intervene_ack", status: "ok", outcome: "delivered", delivered: true,
        deliveryLedgerDeferred: true,
      }),
      {
        getSessionWorktreeState: vi.fn(async () => ({
          sessionStatus: "completed", worktreeId: "wt-1", worktreeState: "removed",
        })),
      },
    );

    const response = await intervene({ caller_info: { source: "system" } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ delivered: true });
    expect(repository.register).toHaveBeenCalledTimes(1);
    expect(commands).toHaveLength(1);
    await app.close();
  });

  it("delivers to a running session even when its worktree reads as removed", async () => {
    const { app, repository, commands, intervene } = makeApp(
      async () => ({
        type: "intervene_ack", status: "ok", outcome: "delivered", delivered: true,
        deliveryLedgerDeferred: true,
      }),
      {
        getSessionWorktreeState: vi.fn(async () => ({
          sessionStatus: "running", worktreeId: "wt-1", worktreeState: "removed",
        })),
      },
    );

    const response = await intervene();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ delivered: true });
    expect(repository.register).toHaveBeenCalledTimes(1);
    expect(commands).toHaveLength(1);
    await app.close();
  });
});
