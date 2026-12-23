import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createAuditWriter } from "../src/audit/audit_writer.js";
import { createProfileUseAccess } from "../src/session/profile_use_access.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import Fastify from "fastify";
import { requestProfileUse } from "../../soul-server-ts/src/control_plane/profile_use_client.js";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { deliveryHandlers } from "../src/mcp/delivery_handlers.js";
import { replayPendingImmediateDeliveriesForNode } from "../src/production.js";
import { createCardDispatchRuntime } from "../src/cards/card_dispatch_runtime.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { RecurringJobService } from "../src/recurring-jobs/service.js";
import { SqlRecurringJobRepository } from "../src/recurring-jobs/repository.js";
import { createRecurringJobTargetValidator } from "../src/recurring-jobs/target_validator.js";
import { SessionCommandRouter } from "../src/session/session_command_router.js";
import { registerSessionCommandRoutes } from "../src/session/session_command_routes.js";
import { registerSessionActionCommandRoutes } from "../src/session/session_action_command_routes.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("preserves existing launch access and audits profile denials for users and agents", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const live = sql as unknown as LivePostgresSql;
  const audit = createAuditWriter(live, error => { throw error; });
  const app = Fastify();
  try {
    const sessionId = "800f611e-8b9e-4a54-8ac9-130c59297128";
    const [owner] = await sql<{ id: string }[]>`
      INSERT INTO users (email, is_admin) VALUES ('profile-owner@example.test', true) RETURNING id
    `;
    const [member, legacy] = await sql<{ id: string }[]>`
      INSERT INTO users (email) VALUES ('profile-member@example.test'), ('profile-legacy@example.test') RETURNING id
    `;
    const [category] = await sql<{ id: string }[]>`
      INSERT INTO categories (kind, name) VALUES ('agent_profile', 'Restricted') RETURNING id
    `;
    const [child] = await sql<{ id: string }[]>`
      INSERT INTO categories (kind, name, parent_id)
      VALUES ('agent_profile', 'Nested', ${category!.id}) RETURNING id
    `;
    await sql`
      INSERT INTO agent_profiles (agent_id, name, owner_user_id, category_id)
      VALUES ('open', 'Open', ${owner!.id}, NULL), ('restricted', 'Restricted', ${owner!.id}, ${child!.id})
    `;
    await sql`
      INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      SELECT id, 'user', ${member!.id} FROM roles WHERE system_key = 'default_users'
    `;
    await sql.unsafe(readFileSync(new URL(
      "../../packages/db-schema/sql/migrations/036_profile_use_compatibility.sql", import.meta.url,
    ), "utf8"));
    const sqlResolver = { resolveSql: async () => live, close: async () => {} };
    const access = createProfileUseAccess(sqlResolver, audit.recordRefusal);
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({
      type: "node_register", node_id: "local", supported_backends: ["claude"],
      agents: [{ id: "restricted", aliases: ["restricted-alias"], backend: "claude", default_preset: "model" }],
      model_presets: [{ id: "model", label: "Model", backend: "claude", available: true }],
    });
    const router = new SessionCommandRouter({ registry });
    const sendPendingCommand = vi.fn();
    const bridge = { sendPendingCommand } as never;
    const availability = { requireAvailable: vi.fn(), resolveForNode: () => ({ available: true }) };
    const runtime = await createCardDispatchRuntime({
      sqlResolver, profileUse: access, router, bridge, availability: availability as never,
      resolveAccountLanguage: async () => undefined, defaultExecutionNodeId: () => "local",
      notifier: {} as never, admin: {} as never, broadcaster: { append: vi.fn() } as never,
      warn: vi.fn(), onFolderHeaderUpdated: async () => {}, resolveSessionOwner: async () => null,
      findUserByEmail: async () => null,
    });
    const cards = await runtime.serviceProvider();
    const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: member!.id };
    const authorizeProfile = (id: string) => access.require({ user: member!.id }, id, "web");
    registerSessionCommandRoutes(app, {
      router, bridge, nodeCredentials: null,
      requireProfileUse: (request, id) => {
        expect(request.headers["x-soulstream-agent-session-id"]).toBe(sessionId);
        expect(request.headers["x-soulstream-node-id"]).toBe("local");
        return access.require({ sessionId }, id, "mcp");
      },
      createSessionLifecycle: { prepare: async ({ body }) => ({ payload: body, requireProfileUse: authorizeProfile }) },
    });
    registerSessionActionCommandRoutes(app, {
      router, bridge,
      requireResumeProfile: (_request, sessionId) => access.requireResume(sessionId, authorizeProfile),
    });
    const cardInput = {
      ...actor, folderId: "profile-use", title: "Profile use", request: "Start",
      nodeId: "local", modelPreset: "model", assignee: { kind: "agent" as const, agentId: "restricted" },
    };
    await sql`INSERT INTO folders (id, name) VALUES ('profile-use', 'Profile use')`;
    const cardId = (await cards.createCard(cardInput)).operation.target_id;
    const queuedId = (await cards.createCard(cardInput)).operation.target_id;
    const openQueuedId = (await cards.createCard({
      ...cardInput, assignee: { kind: "agent", agentId: "open" },
    })).operation.target_id;
    await runtime.dispatcher.pause();
    await cards.setCardStatus({ ...actor, cardId: queuedId, status: "queued" });
    await cards.setCardStatus({ ...actor, cardId: openQueuedId, status: "queued" });

    const timerLaunch = vi.fn();
    let now = new Date("2026-12-23T00:00:00Z");
    const timer = new RecurringJobService({
      repository: new SqlRecurringJobRepository(sqlResolver), now: () => now,
      launcher: { isNodeConnected: () => true, createRecurringSession: timerLaunch, findDurableSession: async () => null },
      validateTarget: createRecurringJobTargetValidator({
        registry, profileUse: access,
        modelPresetAvailability: { requireAvailable: vi.fn(), chooseUsablePreset: vi.fn() },
        listFolders: async () => [{ id: "profile-use" }],
        findUserByEmail: async () => ({ email: "profile-member@example.test", isAdmin: false,
          allowedFolderIds: ["profile-use"], policy: { allows: () => true } as never }),
      }),
    });
    const job = await timer.create({
      ownerEmail: "profile-member@example.test", actorId: member!.id, callerInfo: {}, source: "browser",
    }, {
      idempotencyKey: "profile-timer", name: "Profile use", prompt: "Start", nodeId: "local",
      agentId: "restricted", modelPreset: "model", runAt: "2026-12-23T00:01:00Z", timezone: "UTC",
      folderId: "profile-use",
    });

    for (const user of [member!, legacy!]) {
      for (const profile of ["open", "restricted", "yaml-only"]) {
        await access.require({ user: user.id }, profile, "web");
      }
    }

    const [deny] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Profile deny') RETURNING id`;
    await sql`
      INSERT INTO role_entries (role_id, resource_kind, category_id, effect)
      VALUES (${deny!.id}, 'agent_category', ${category!.id}, 'deny')
    `;
    await sql`
      INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${deny!.id}, 'user', ${member!.id}), (${deny!.id}, 'user', ${owner!.id})
    `;
    await sql`
      INSERT INTO sessions (session_id, agent_id, created_by_user_id)
      VALUES (${sessionId}, 'open', ${member!.id})
    `;
    await expect(access.require({ user: member!.id }, "restricted", "web")).rejects.toMatchObject({
      statusCode: 403, message: expect.stringContaining("restricted"),
    });
    const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    const worker = { baseUrl, headers: {} };
    const allowedWorker = await requestProfileUse(worker, "local", sessionId, "open");
    expect(allowedWorker.status, await allowedWorker.text()).toBe(204);
    const deniedWorker = await requestProfileUse(worker, "local", sessionId, "restricted");
    expect(deniedWorker.status).toBe(403);
    expect(await deniedWorker.json()).toMatchObject({ error: {
      code: "PROFILE_USE_DENIED", message: expect.stringContaining("restricted"),
    } });
    await access.require({ sessionId }, "open", "mcp");
    await access.require({ user: owner!.id }, "restricted", "web");

    const queuedActor = { ...actor, cardId: openQueuedId };
    const settings = { folderId: "profile-use", nodeId: "local", modelPreset: "model" };
    const denied = { code: "PROFILE_USE_DENIED", statusCode: 403 };
    await expect(cards.patchCard({
      ...queuedActor, assignee: { kind: "agent", agentId: "restricted" },
    })).rejects.toMatchObject(denied);
    await expect(cards.saveExecutionSettings({
      ...queuedActor, ...settings, agentId: "restricted",
    })).rejects.toMatchObject(denied);
    await expect(cards.updateUnstartedCard({
      ...queuedActor, actorKind: "agent", actorSessionId: sessionId, actorUserId: null,
      agentId: "restricted", idempotencyKey: "profile-queued-update",
    }, async () => {})).rejects.toMatchObject(denied);
    expect((await cards.getCard(openQueuedId))?.card).toMatchObject({
      status: "queued", assignee_agent_id: "open",
    });
    await cards.saveExecutionSettings({ ...actor, cardId: queuedId, ...settings, agentId: "restricted" });
    await cards.patchCard({
      ...queuedActor, actorUserId: owner!.id, assignee: { kind: "agent", agentId: "restricted" },
    });
    expect((await cards.getCard(openQueuedId))?.card.assignee_agent_id).toBe("restricted");
    await cards.setCardStatus({ ...queuedActor, status: "on_hold" });

    const deniedStart = await app.inject({ method: "POST", url: "/api/sessions", payload: {
      nodeId: "local", profile: "restricted-alias", prompt: "Start",
    } });
    expect(deniedStart.statusCode, deniedStart.body).toBe(403);
    expect(deniedStart.json().error.message).toContain("restricted");

    const execution = await runtime.executionServiceProvider();
    await expect(execution.execute({ ...actor, cardId, idempotencyKey: "profile-card-run" }))
      .rejects.toMatchObject({ statusCode: 403 });
    await expect(cards.setCardStatus({ ...actor, cardId, status: "queued" })).rejects.toMatchObject({ statusCode: 403 });

    runtime.dispatcher.resume();
    await runtime.dispatcher.dispatch();
    expect((await cards.getCard(queuedId))?.card).toMatchObject({
      status: "blocked", blocked_detail: expect.stringContaining("restricted"),
    });

    now = new Date(job.nextRunAt!);
    expect(await timer.reserveAndDispatchDueJob(job)).toMatchObject({
      state: "error", reasonCode: "PROFILE_USE_DENIED", reasonMessage: expect.stringContaining("restricted"),
    });
    expect(timerLaunch).not.toHaveBeenCalled();

    const targetId = "d4a6e883-e9a8-4b92-9aaa-2ed843e582a0";
    await sql`INSERT INTO sessions (session_id, node_id, agent_id, status, created_by_user_id)
      VALUES (${targetId}, 'local', 'restricted', 'completed', ${member!.id})`;
    const deniedResume = await app.inject({ method: "POST", url: `/api/sessions/${targetId}/intervene`, payload: { text: "Resume" } });
    expect(deniedResume.statusCode, deniedResume.body).toBe(403);
    expect(deniedResume.json().error.message).toContain("restricted");
    expect(sendPendingCommand).not.toHaveBeenCalled();

    const ledger = new SessionDeliveryRepository(sql);
    const deliveryId = "74ce6a74-2d92-4e33-aa73-97c7e2f05593";
    const source = "coordinator_request";
    const canonical = buildCanonicalDeliveryPayload({
      text: "Replay", user: "agent", source, relationKey: deliveryId, completionId: deliveryId,
    });
    await ledger.register({
      deliveryId, targetSessionId: targetId, sourceSessionId: sessionId, source,
      relationKey: deliveryId, completionId: deliveryId, intent: "durable_next_turn", ...canonical,
    });
    const humanTarget = "ec789a5b-49bf-4602-9ed3-767d1bb27db1";
    const humanDelivery = "4a13e109-0243-4ec8-adfc-d660f3993177";
    await sql`INSERT INTO sessions (session_id, node_id, agent_id, status, created_by_user_id)
      VALUES (${humanTarget}, 'local', 'restricted', 'completed', ${owner!.id})`;
    await ledger.register({
      deliveryId: humanDelivery, targetSessionId: humanTarget, source: "user_message", intent: "human_live_steer",
      relationKey: humanDelivery, completionId: humanDelivery,
      ...buildCanonicalDeliveryPayload({
        text: "Replay human input", user: "human", source: "user_message",
        relationKey: humanDelivery, completionId: humanDelivery,
      }),
    });
    await sql`INSERT INTO audit_entries (occurred_at, entry_type, action, result, channel, user_id, item_kind, item_id, request_id)
      VALUES (NOW(), 'change', 'session.steer.accepted', 'allowed', 'web',
        ${member!.id}, 'session', ${humanTarget}, ${"delivery:" + humanDelivery})`;
    const cardDeliveryId = "dc7c664e-1fd2-4a91-94c5-a2012511106e";
    const cardDelivery = await ledger.register({
      deliveryId: cardDeliveryId, targetSessionId: targetId, sourceSessionId: sessionId,
      source: "card_change", intent: "durable_next_turn", relationKey: cardDeliveryId, completionId: cardDeliveryId,
      ...buildCanonicalDeliveryPayload({
        text: "Resume card", user: "agent", source: "card_change",
        relationKey: cardDeliveryId, completionId: cardDeliveryId,
      }),
    });
    await expect(runtime.sendWorkDelivery(cardDelivery.row)).rejects.toMatchObject({ code: "PROFILE_USE_DENIED" });
    const replay = () => replayPendingImmediateDeliveriesForNode({
      nodeId: "local", connectionId: "test", deliveries: ledger,
      sessionRouter: router, sessionBridge: bridge, profileUse: access, warn: vi.fn(),
    });
    await replay();
    await replay();
    for (const id of [deliveryId, humanDelivery, cardDeliveryId]) expect(await ledger.get(id)).toMatchObject({
      state: "uncertain", aggregate_state: "dead_letter", attempt_count: 1,
      dead_letter_reason: expect.stringContaining("restricted"),
    });

    const repositoryProvider = vi.fn(async () => ledger);
    const coordinator = await deliveryHandlers.send_message_to_coordinator({
      deliveries: { coordinatorSessionId: async () => targetId },
      sessionMessages: {
        deliveryRepositoryProvider: repositoryProvider,
        requireResumeProfile: (_caller: unknown, id: string, callerSessionId: string) =>
          access.requireResume(id, agentId => access.require({ sessionId: callerSessionId }, agentId, "mcp")),
      },
    } as never, { text: "Continue" }, { callerSessionId: sessionId } as never);
    expect(coordinator).toMatchObject({
      isError: true, structuredContent: { code: "PROFILE_USE_DENIED", error: expect.stringContaining("restricted") },
    });
    expect(repositoryProvider).not.toHaveBeenCalled();
    expect(sendPendingCommand).not.toHaveBeenCalled();

    await audit.flush();
    expect(await sql`
      SELECT channel, item_id, result FROM audit_entries
      WHERE action = 'agent_profile.use' ORDER BY channel
    `).toEqual([
      { channel: "mcp", item_id: "restricted", result: "refused" },
      { channel: "mcp", item_id: "restricted", result: "refused" },
      { channel: "mcp", item_id: "restricted", result: "refused" },
      { channel: "system", item_id: "restricted", result: "refused" },
      { channel: "system", item_id: "restricted", result: "refused" },
      { channel: "system", item_id: "restricted", result: "refused" },
      { channel: "system", item_id: "restricted", result: "refused" },
      { channel: "system", item_id: "restricted", result: "refused" },
      ...Array.from({ length: 7 }, () => ({ channel: "web", item_id: "restricted", result: "refused" })),
    ]);
  } finally {
    await app.close();
    await audit.close();
    await db.cleanup();
  }
}, 60000);
