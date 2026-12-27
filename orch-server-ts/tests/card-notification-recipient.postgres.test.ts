import { setSteeringExecutionTurn } from "../src/session/steering_delivery_invoker.js";
import { notificationPreferencesFromUserPrefs } from "../src/user/user_preferences_routes.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { blockAssigneeError } from "../src/cards/card_assignee_error.js";
import { createSessionNotificationSink } from "../src/notifications/session_notification_sink.js";
import { PushNotifier } from "../src/push/push_notifier.js";
import type { NodeRegistryEvent } from "../src/node/registry.js";
import { expect, it, vi } from "vitest";
import { cardNotificationRecipients } from "../src/cards/card_question_board.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("routes shared-agent and legacy alerts to the person behind the run and sends one card failure alert", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [admin] = await sql`INSERT INTO users(email) VALUES ('owner@local') RETURNING id`;
    const resolveSql = async () => sql as unknown as LivePostgresSql;
    const cardSql = createFolderContentSqlAdapter(await resolveSql());
    const repository = new CardDispatchRepository(async () => cardSql);
    const lookup = cardNotificationRecipients(resolveSql, {
      cardCreatorActor: id => repository.cardCreatorActor(id),
    });
    const card = { id: "legacy", assignee_user_id: null, assignee_session_id: null };
    await sql`INSERT INTO users(email, disabled) VALUES ('disabled@example.test', true)`;
    await sql`INSERT INTO sessions(session_id) VALUES ('legacy-chat')`;
    expect(await lookup.resolveRecipient(card)).toBe("owner@local");
    expect(await lookup.resolveSession("legacy-chat")).toMatchObject({ email: "owner@local" });

    expect(await lookup.resolveRecipient({ ...card, assignee_user_id: "missing" })).toBe("owner@local");
    const [member] = await sql`INSERT INTO users(email) VALUES ('member@example.test') RETURNING id`;
    expect(await lookup.resolveRecipient(card)).toBeNull();
    expect(await lookup.resolveRecipient({ ...card, assignee_user_id: String(member?.id) })).toBe("member@example.test");

    await sql`INSERT INTO user_email_aliases(email,user_id) VALUES ('old@example.test', ${member!.id})`;
    expect(await lookup.userEmail(" Old@Example.Test ")).toBe("member@example.test");
    expect(await lookup.userEmail(" MEMBER@Example.Test ")).toBe("member@example.test");
    await sql`INSERT INTO sessions(session_id,pas_kind,created_by_user_id,agent_owner_user_id)
      VALUES ('personal','extra',${member!.id},${member!.id})`;
    await sql`INSERT INTO sessions(session_id,metadata,created_by_user_id,agent_owner_user_id)
      VALUES ('old-pas','[{"type":"persistent_session","value":{"enabled":true}}]',${member!.id},${member!.id})`;
    expect(await lookup.resolveSession("old-pas")).toMatchObject({ email: "member@example.test" });
    await sql`UPDATE users SET is_admin=true WHERE id=${admin!.id}`;
    await sql`INSERT INTO sessions(session_id,metadata,created_by_user_id,agent_owner_user_id) VALUES
      ('migrated-pas','[{"type":"persistent_session","value":{"enabled":true}}]',${member!.id},${admin!.id}),
      ('member-chat','[]',${member!.id},NULL),
      ('admin-chat','[{"type":"caller_info","value":{"source":"browser","email":"owner@local"}}]',${admin!.id},NULL),
      ('fallback-pas','[{"type":"persistent_session","value":{"enabled":true}}]',${admin!.id},${admin!.id})`;
    for (const sessionId of ["migrated-pas", "member-chat"]) {
      expect(await lookup.resolveSession(sessionId)).toMatchObject({ email: "member@example.test" });
      expect(await lookup.resolveRecipient({ ...card, assignee_session_id: sessionId })).toBe("member@example.test");
    }
    expect(await lookup.resolveSession("fallback-pas")).toMatchObject({ email: null });
    expect(await lookup.resolveSession("admin-chat")).toMatchObject({ email: "owner@local" });
    const legacy = cardNotificationRecipients(resolveSql, { cardCreatorActor: async () => ({
      actor_session_id: "personal", actor_user_id: null, direct_team: false, original_caller_email: null,
    }) });
    expect(await legacy.resolveRecipient({ ...card, assignee_user_id: "missing" })).toBe("member@example.test");

    await sql`INSERT INTO folders(id,name) VALUES ('jobs','Jobs')`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('shared','Shared',${admin!.id})`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,registered_starter_user_id,caller_session_id) VALUES
      ('timer','shared',${admin!.id},NULL,NULL), ('chat','shared',${member!.id},${member!.id},NULL),
      ('child','shared',${admin!.id},NULL,'chat'), ('assignee','shared',${admin!.id},NULL,NULL),
      ('unattributed','shared',${admin!.id},NULL,NULL)`;
    await sql`INSERT INTO recurring_jobs (
      job_id, owner_user_id, owner_email, execution_caller, name, prompt, schedule_expressions,
      timezone, node_id, agent_id, folder_id, created_idempotency_key, created_by, updated_by
    ) VALUES (
      'job', ${member!.id}, 'member@example.test', '{}', 'Job', 'Prompt', '["0 9 * * *"]',
      'UTC', 'local', 'agent', 'jobs', 'job-create', 'member@example.test', 'member@example.test'
    )`;
    await sql`INSERT INTO recurring_job_runs (
      run_id, job_id, trigger, scheduled_for, session_id, job_snapshot, state
    ) VALUES ('run', 'job', 'scheduled', now(), 'timer', '{}', 'running')`;
    await sql`INSERT INTO cards(id,title,folder_id,position_key,status,assignee_kind,assignee_session_id) VALUES
      ('scheduled-card','Scheduled','jobs','a','todo',NULL,NULL),
      ('chat-card','Chat card','jobs','b','running','session','assignee')`;
    await sql`INSERT INTO folder_operations
      (id,folder_id,target_kind,target_id,operation_type,actor_kind,actor_session_id,payload_json)
      VALUES ('timer-card-op','jobs','card','scheduled-card','create_card','agent','timer','{}'),
             ('chat-card-op','jobs','card','chat-card','create_card','agent','chat','{}')`;
    expect(await lookup.resolveRecipient({ ...card, id: "scheduled-card" })).toBe("member@example.test");
    expect(await lookup.resolveRecipient({ ...card, id: "chat-card" })).toBe("member@example.test");
    expect(await lookup.resolveSession("unattributed")).toMatchObject({ email: null });
    expect(await lookup.resolveSession("timer")).toMatchObject({ email: "member@example.test" });
    expect(await lookup.resolveSession("child")).toMatchObject({ email: "member@example.test", child: true });
    expect(await lookup.resolveSession("assignee")).toMatchObject({ email: "member@example.test", cardId: "chat-card" });

    const refs = { cardId: "chat-card", folderId: "jobs" };
    expect(await lookup.canRead("member@example.test", refs)).toBe(false);
    await sql`UPDATE users SET is_admin=true WHERE id=${member!.id}`;
    expect(await lookup.canRead("member@example.test", refs)).toBe(true);
    await sql`UPDATE users SET is_admin=false WHERE id=${member!.id}`;
    expect(await lookup.canRead("member@example.test", refs)).toBe(false);
    const [role] = await sql`INSERT INTO roles(name) VALUES ('jobs viewer') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
      VALUES (${role!.id},'folder','jobs','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      VALUES (${role!.id},'user',${member!.id})`;
    expect(await lookup.canRead("member@example.test", refs)).toBe(true);
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`UPDATE cards SET folder_id='private' WHERE id='chat-card'`;
    expect(await lookup.canRead("member@example.test", refs)).toBe(false);
    await sql`UPDATE cards SET folder_id='jobs' WHERE id='chat-card'`;
    await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    expect(await lookup.canRead("member@example.test", refs)).toBe(false);
    const send = vi.fn(async (_token: string, _title: string, _body: string, _data: Readonly<Record<string, unknown>>) =>
      ({ ok: true, invalidToken: false }));
    const warn = vi.fn();
    const notifier = new PushNotifier({
      canRead: async () => true,
      provider: { send },
      repository: { listTokens: async (email: string) => [{ deviceId: email, expoToken: email }] } as never,
      catalog: { findSessionFolderId: () => "jobs", listFolders: () => [] },
      resolveNodeEmail: () => "owner@local",
      loadRecipientLanguage: async () => "en",
      onWarning: warn,
    });
    const sink = createSessionNotificationSink({
      resolveSession: lookup.resolveSession, findFolder: () => "jobs", notifier,
    });
    const update = (id: string, data: Record<string, unknown>): NodeRegistryEvent => ({
      type: "node_session_session_updated", nodeId: "local", committedIngress: true, appliedEventId: 10,
      data: { agentSessionId: id, last_event_id: 10, termination_event_id: data.status === "error" ? 10 : null, ...data },
    });
    await sink([
      update("chat", { pending_attentions_delta: { input: { value: {
        id: "input", kind: "input_request", title: "입력 요청", body: "Pick one",
      } } } }),
      update("timer", { status: "error", termination_reason: "error_aborted" }),
      update("child", { status: "error", termination_reason: "error_aborted" }),
      update("chat", { status: "error", termination_reason: "limit_hit" }),
      update("assignee", { status: "error", termination_reason: "error_aborted" }),
    ]);
    expect(send.mock.calls.map(([token, title, , data]) => [token, title, data.kind])).toEqual([
      ["member@example.test", "Input requested", "session_attention"],
      ["member@example.test", "Session failed", "session_error"],
    ]);
    send.mockClear();

    let dispatcher: CardDispatcher;
    const cards = new CardControlPlaneService(cardSql, {
      appendEventTx: async (tx, event) => {
        const [row] = await tx<{ id: number }[]>`SELECT event_append(${event.sessionId},${event.eventType},
          ${event.payload},${event.searchableText},${event.createdAt},${event.dedupeKey ?? null}) AS id`;
        return row!.id;
      },
    }, undefined, change => dispatcher.acceptMutation(change));
    dispatcher = new CardDispatcher({
      cards: async () => cards, repository, defaultNodeId: () => "local",
      resolveTarget: () => { throw new Error("No launch expected"); },
      launch: async () => {}, sendMessage: async () => {}, deliveryExists: async () => false,
      abandonDelivery: async () => {}, warn,
      notify: async input => {
        const recipient = await lookup.resolveRecipient({ ...card, id: input.cardId });
        if (recipient) await notifier.notifyCard(input, recipient);
      },
    });
    const detail = (await cards.getCard("chat-card"))!;
    await blockAssigneeError(cards, detail.card, { termination_reason: "error_aborted" }, warn);
    await dispatcher.drain();
    await sink([update("assignee", { status: "error", termination_reason: "error_aborted" })]);
    expect(send.mock.calls.map(([token, , , data]) => [token, data.kind])).toEqual([
      ["member@example.test", "card_blocked"],
    ]);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    await db.cleanup();
  }
}, 120000);

it.each(["completed", "error"] as const)("routes team activity and %s to the verified caller across turn teardown", async status => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [user] = await sql`INSERT INTO users(email,is_admin) VALUES ('person@example.test',true) RETURNING id`;
    await sql`INSERT INTO users(email) VALUES ('other@example.test')`;
    await sql`INSERT INTO sessions(session_id,pas_kind,agent_owner_user_id,execution_registration_id,node_id,status)
      VALUES ('team','team',NULL,'run','node','running')`;
    const lookup = cardNotificationRecipients(async () => sql as unknown as LivePostgresSql, {
      cardCreatorActor: async () => null,
    });
    expect((await lookup.resolveSession("team"))?.email).toBeNull();
    await sql`INSERT INTO steering_turn_history VALUES ('team','turn',ARRAY[${user!.id}::uuid],'{}')`;
    await sql`INSERT INTO steering_active_turns VALUES ('team','run','turn','{}',true)`;
    const send = vi.fn(async (_token: string, _title: string, _body: string, _data: Readonly<Record<string, unknown>>) => ({ ok: true, invalidToken: false }));
    const web = vi.fn(async () => true);
    const notifier = new PushNotifier({
      canRead: lookup.canRead, webNotifications: { send: web }, provider: { send },
      repository: { listTokens: async () => [{ deviceId: "phone", expoToken: "token" }] } as never,
      catalog: { findSessionFolderId: () => null, listFolders: () => [] },
      resolveNodeEmail: () => undefined, onWarning: vi.fn(),
      loadNotificationPreferences: async email => {
        const [row] = await sql`SELECT prefs FROM user_preferences WHERE email = ${email}`;
        return notificationPreferencesFromUserPrefs(row?.prefs);
      },
    });
    const sink = createSessionNotificationSink({ resolveSession: lookup.resolveSession, findFolder: () => null, notifier });
    const terminal: NodeRegistryEvent = {
      type: "node_session_session_updated", nodeId: "node", committedIngress: true, appliedEventId: 7,
      data: { agentSessionId: "team", last_event_id: 7, termination_event_id: 7, status },
    };
    const activity: NodeRegistryEvent = { ...terminal, appliedEventId: undefined, activity: { eventId: 8, body: "Update" } };
    expect((await lookup.resolveSession("team", 7))?.email).toBeNull();
    await sink([activity]);
    expect(web).not.toHaveBeenCalled();
    await sql`INSERT INTO user_preferences(email,prefs) VALUES ('person@example.test',
      '{"notifications":{"categories":{"activity_updates":true}}}')`;
    await sink([activity, { ...activity, activity: { eventId: 9, body: "Self", actorEmail: "PERSON@example.test" } }]);
    expect(web).toHaveBeenCalledWith("person@example.test", expect.objectContaining({ body: "Update" }));
    expect(await setSteeringExecutionTurn(sql, {
      sessionId: "team", nodeId: "node", registrationId: "run", turnId: "turn", deliveryIds: null,
    })).toBe(true);
    expect((await lookup.resolveSession("team"))?.email).toBeNull();
    const reason = status === "completed" ? "completed_ok" : "error_aborted";
    const [transition] = await sql`SELECT * FROM session_apply_terminal_transition(
      'team', ${status}, ${reason}, NULL, 'not_required', NULL, 7, NOW()
    )`;
    expect(transition?.applied).toBe(true);
    const [session] = await sql`SELECT execution_registration_id FROM sessions WHERE session_id = 'team'`;
    expect(session?.execution_registration_id).toBeNull();
    expect((await lookup.resolveSession("team", 8))?.email).toBeNull();
    if (status === "completed") {
      await sink([terminal]);
      expect(web).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
      await sql`UPDATE user_preferences SET prefs =
        '{"notifications":{"categories":{"session_complete":true,"activity_updates":true}}}'
        WHERE email = 'person@example.test'`;
    }
    await sink([terminal, terminal]);
    expect(web).toHaveBeenCalledTimes(2);
    expect(web).toHaveBeenLastCalledWith("person@example.test", expect.anything());
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![3].kind).toBe(status === "completed" ? "session_complete" : "session_error");
  } finally {
    await db.cleanup();
  }
});
