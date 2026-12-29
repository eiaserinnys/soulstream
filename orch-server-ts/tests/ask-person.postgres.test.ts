import Fastify, { type FastifyRequest } from "fastify";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { isAskRun, reserveAskRun } from "../src/session/steering_delivery_invoker.js";
import { replayPendingImmediateDeliveriesForNode } from "../src/production.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { createProfileUseAccess } from "../src/session/profile_use_access.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import type { McpHostOptions } from "../src/mcp/types.js";

it.each(["manual", "assistant"])("only an explicit choice releases the receiver’s exact %s draft once", async source => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [a, b, c] = await sql`INSERT INTO users(email,display_name,is_admin)
      VALUES ('a@test.org','Alice',true),('b@test.org','Bob',false),('c@test.org','Carol',false) RETURNING id`;
    const asker = a!.id,
      receiver = b!.id;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test')
      ON CONFLICT(setting_key) DO UPDATE SET value=EXCLUDED.value`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('private','Private',${asker})`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'agent_profile',p.principal_id FROM roles r CROSS JOIN agent_profiles p
      WHERE r.system_key='admin' AND p.agent_id='private'`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('a','A','home',${asker}),('b','B','home',${receiver})`;
    await sql`INSERT INTO sessions(session_id,node_id,folder_id,agent_id,created_by_user_id,registered_starter_user_id,status)
      VALUES ('caller','local','a','private',${asker},${asker},'completed')`;
    await sql`INSERT INTO sessions(session_id,folder_id,agent_id,created_by_user_id,metadata)
      VALUES ('coordinator','a','private',${asker},'[{"type":"persistent_session","value":{"enabled":true}}]'),
        ('assistant','b','private',${receiver},'[]')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('coordinator','{"session_id":"coordinator"}','test')
      ON CONFLICT(setting_key) DO UPDATE SET value=EXCLUDED.value`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('editors') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${c!.id})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','b','edit')`;
    const turn = vi.fn(async () => {});
    const onQuestionAsked = vi.fn();
    const cards = new CardControlPlaneService(
      createFolderContentSqlAdapter(sql as never),
      { appendEventTx: appendCardEventTx },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      onQuestionAsked,
      undefined,
      undefined,
      { checkAnswerTurn: turn },
    );
    const recordRefusal = vi.fn();
    const options = {
      audit: { recordRefusal },
      askSql: sql,
      isAskRun: (id: string) => isAskRun(sql, id),
      cards: { cardServiceProvider: async () => cards },
    } as unknown as McpHostOptions;
    const call = (id: string | null, principal: "external" | "internal" = "internal") =>
      executeMcpTool(options, "ask_person", {}, { principal, callerSessionId: id, nodeId: "local" });
    const start = async (id: string) => {
      await reserveAskRun(sql, id, receiver, asker);
      await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,folder_id,caller_session_id,prompt)
        VALUES (${id},'private',${asker},'b','caller',${"From Alice\nQuoted question:\n> SECRET question\n> next"})`;
      const { access } = await resolveAgentEffectivePermission(sql, id);
      expect(access.restricted).toBe(true);
      const accepted = await executeMcpTool(
        {
          ...options,
          resolveOwnerAccess: async () => access,
          resolveSessionOwner: async () => ({ access, ownerEmail: "a@test.org" }) as never,
        },
        "ask_person",
        {},
        { principal: "internal", callerSessionId: id, nodeId: "local" },
      );
      expect(accepted).toMatchObject({ structuredContent: { accepted: true } });
      const [card] =
        await sql`SELECT * FROM cards WHERE id=(SELECT target_id FROM folder_operations WHERE idempotency_key=${"ask-answer:" + id})`;
      expect(card).toMatchObject({
        created_by_user_id: receiver,
        assignee_user_id: receiver,
        assignee_session_id: null,
        review_session_id: null,
        status: "blocked",
      });
      expect(card!.request).toContain("SECRET question\nnext");
      expect(card!.title).not.toMatch(/Alice|SECRET/);
      return String(card!.id);
    };
    const open = async (card: string) =>
      (
        await sql`SELECT * FROM card_questions WHERE card_id=${card} AND answer IS NULL AND withdrawn_at IS NULL`
      )[0]!;
    const actor = { actorKind: "user" as const, actorUserId: "b@test.org", actorSessionId: null };
    const deliveries = () => sql`SELECT * FROM session_deliveries WHERE source='card_change'`;
    const cardId = await start("run");
    expect(await sql`SELECT session_id FROM sessions WHERE card_id=${cardId}`).toHaveLength(0);
    await sql`INSERT INTO sessions(session_id,folder_id,agent_id,caller_session_id,created_by_user_id)
      VALUES ('child','b','private','run',${asker})`;
    for (const id of ["child", "caller", null]) expect((await call(id)).isError).toBe(true);
    expect((await call("run", "external")).isError).toBe(true);
    const originalQuestion = await open(cardId);
    expect.soft(onQuestionAsked).toHaveBeenCalledExactlyOnceWith({ cardId, questionId: originalQuestion.id });
    await call("run");
    expect.soft(onQuestionAsked).toHaveBeenCalledTimes(1);
    expect(await sql`SELECT * FROM cards WHERE folder_id='b'`).toHaveLength(1);
    const first = await open(cardId);
    expect(first).toMatchObject({
      title: "What do you want to answer?",
      session_id: null,
      options: ["Don't answer"],
      attachments: [],
    });
    const text = "SECRET answer\n\n````\n<!-- hidden --> [link](https://example.org)";
    const api = Fastify();
    const users = createLiveAuthenticatedUserResolvers({
      jwt: {
        issueToken: async () => "dashboard",
        verifyToken: async (token) => token === "editor" ? { email: "c@test.org" } :
          token === "dashboard" ? { email: actor.actorUserId } : null,
      },
      resolveOAuthToken: async (token) =>
        token === "connected-app"
          ? {
              email: actor.actorUserId,
              displayName: "Bob",
              clientId: "connected",
              clientName: "Connected",
              scopes: ["cards:read"],
            }
          : null,
    });
    registerProductionAuthGuard(api, {
      resolveTokenAccess: async (request) =>
        (await users.resolveUser(request))
          ? { ok: true }
          : { ok: false, statusCode: 401, detail: "Authentication required" },
      resolveOAuthAccess: users.resolveOAuthAccess,
    });
    const policySql = sql as unknown as Parameters<typeof readFolderPolicy>[0];
    const receiverPolicy = await readFolderPolicy(policySql, receiver);
    const editorPolicy = await readFolderPolicy(policySql, c!.id);
    expect(receiverPolicy.allows("b", "use")).toBe(true);
    expect(editorPolicy.allows("b", "edit")).toBe(true);
    registerCardRoutes(api, {
      provider: { listFolders: () => [{ id: "b" }] },
      accessProvider: {
        resolveAccess: async (request: FastifyRequest) => {
          const email = await users.resolveEmail(request);
          if (email === actor.actorUserId) return { restricted: true, policy: receiverPolicy };
          if (email === "c@test.org") return { restricted: true, policy: editorPolicy };
          throw new Error("Unexpected dashboard identity");
        },
      },
      resolveDashboardUserId: users.resolveEmail,
      cardServiceProvider: async () => cards,
      environment: "production",
    } as unknown as FolderRouteOptions);
    const answerViaHttp = (questionId: string, token: string, payload: Record<string, string>) =>
      api.inject({
        method: "POST",
        url: "/api/cards/" + cardId + "/questions/" + questionId + "/answer",
        headers: { authorization: "Bearer " + token },
        payload: { ...payload, idempotencyKey: "http-" + token + "-" + questionId + (payload.option ?? "") },
      });
    const typedInput = { mode: "text", answer: "First draft" };
    if (source === "assistant") {
      await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
      await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,registered_starter_user_id,pas_kind) VALUES
        ('own','private','private',${receiver},${receiver},null),('shared','private','private',${receiver},null,'team'),
        ('visible','private','b',${receiver},${receiver},null)`;
      const propose = (callerSessionId: string | null, card_id = cardId, principal: "internal" | "external" = "internal", body = text) =>
        executeMcpTool(options, "draft_answer", { card_id, text: body }, { principal, callerSessionId, nodeId: "local" });
      for (const session of ["run", "child", "shared", "visible", "caller", null])
        expect((await propose(session)).isError, String(session)).toBe(true);
      expect((await propose("own", cardId, "external")).isError).toBe(true);
      await sql`INSERT INTO user_preferences(email,prefs) VALUES ('b@test.org','{"language":"ko"}')
        ON CONFLICT(email) DO UPDATE SET prefs=EXCLUDED.prefs`;
      await sql`UPDATE sessions SET folder_id='private' WHERE session_id IN ('run','child')`;
      for (const session of ["run", "child"]) expect((await propose(session)).isError).toBe(true);
      const missing = await propose("own", "00000000-0000-0000-0000-000000000000");
      expect(missing.isError).toBe(true);
      expect(missing.content[0]).toMatchObject({ text: "이 질문에는 초안을 작성할 수 없습니다." });
      const ordinary = await cards.createCard({ ...actor, folderId: "b", title: "Ordinary", request: "Check",
        assignee: { kind: "human", userId: receiver } });
      const ordinaryId = String(ordinary.operation.target_id);
      await cards.askQuestion({ actorKind: "agent", actorSessionId: "assistant", cardId: ordinaryId, text: "Ready?", options: ["Yes"] });
      expect((await propose("own", ordinaryId)).content).toEqual(missing.content);
      expect(await propose("own", cardId, "internal", " ")).toMatchObject({ isError: true });
      const oversized = await propose("own", cardId, "internal", "SECRET ".repeat(200));
      expect(oversized.isError).toBe(true);
      expect(recordRefusal).toHaveBeenCalledWith(expect.objectContaining({
        action: "ask_person.refused",
        reason: "long",
      }));
      expect(JSON.stringify(recordRefusal.mock.calls)).not.toContain("SECRET");
      expect((await open(cardId)).id).toBe(first.id);
      expect(await propose("own")).toMatchObject({ structuredContent: { message: expect.stringContaining("press Send") } });
      const waiting = await open(cardId);
      const detail = await api.inject({
        method: "GET",
        url: "/api/cards/" + cardId,
        headers: { authorization: "Bearer dashboard" },
      });
      expect(detail.statusCode, detail.body).toBe(200);
      const questions = detail.json().questions;
      expect(questions).toContainEqual(expect.objectContaining({ id: waiting.id, answerPreview: true }));
      expect(questions.find((question: { id: string }) => question.id === first.id)).not.toHaveProperty("answerPreview");
      expect(waiting.options).toEqual(["Send", "Don't send", "Start over"]);
      expect(waiting.text).toContain("\n" + text + "\n");
      expect((await propose("own")).content[0]).toMatchObject({ text: expect.stringContaining("Start over") });
      // Folder edit access alone cannot approve or discard another person’s draft.
      for (const option of ["Start over", "Send"]) {
        const denied = await answerViaHttp(waiting.id, "editor", { mode: "choice", option });
        expect(denied.statusCode, denied.body).toBe(403);
        expect((await open(cardId)).id).toBe(waiting.id);
      }
      expect(await deliveries()).toHaveLength(0);
      const reset = await answerViaHttp(waiting.id, "dashboard", { mode: "choice", option: "Start over" });
      expect(reset.statusCode, reset.body).toBe(200);
      const again = await open(cardId);
      expect(again.id).not.toBe(first.id);
      expect(again.text).toBe(first.text);
      expect((await propose("own")).isError).toBeFalsy();
      expect(await deliveries()).toHaveLength(0);
      const preview = await open(cardId);
      const [sent, race] = await Promise.all([
        answerViaHttp(preview.id, "dashboard", { mode: "choice", option: "Send" }),
        propose("own", cardId, "internal", "replacement"),
      ]);
      expect(sent.statusCode, sent.body).toBe(200);
      expect(race.isError).toBe(true);
      expect((await propose("own")).content).toEqual(missing.content);
      const rows = await deliveries();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.target_session_id).toBe("caller");
      expect(rows[0]!.payload.text.endsWith(text)).toBe(true);
      const audit = await sql`SELECT * FROM audit_entries WHERE action='draft_answer'`;
      expect(audit).toHaveLength(2);
      for (const entry of audit) expect(entry).toMatchObject({ user_id: receiver, item_id: cardId });
      expect(JSON.stringify(audit)).not.toContain("SECRET");
      await api.close();
      return;
    }
    const refused = await answerViaHttp(first.id, "connected-app", typedInput);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().detail.error.message).toContain("Only the person originally asked");
    expect((await open(cardId)).id).toBe(first.id);
    const direct = await answerViaHttp(first.id, "dashboard", typedInput);
    expect(direct.statusCode, direct.body).toBe(200);
    const initial = await open(cardId);
    // An old client may send only the label as free text.
    await cards.answerQuestion({ ...actor, cardId, questionId: initial.id, answer: "Send" });
    const typed = await open(cardId);
    expect(typed.text).toContain("\nSend\n");
    await cards.answerQuestion({ ...actor, cardId, questionId: typed.id, mode: "text", answer: text });
    const draft = await open(cardId);
    expect(draft.text).toContain("`````\n" + text + "\n`````");
    expect(await deliveries()).toHaveLength(0);
    expect(draft.text).toContain("Send this answer to Alice, a@test.org?");
    const deniedSend = await answerViaHttp(draft.id, "connected-app", { mode: "choice", option: "Send" });
    expect(deniedSend.statusCode, deniedSend.body).toBe(422);
    expect(deniedSend.json().detail.error.message).toContain("Only the person originally asked");
    expect((await open(cardId)).id).toBe(draft.id);
    expect(await deliveries()).toHaveLength(0);
    await api.close();
    const send = { ...actor, cardId, questionId: draft.id, mode: "choice" as const, option: "Send" };
    await expect(cards.answerQuestion({ ...send, answer: "extra" })).rejects.toThrow();
    await expect(
      cards.answerQuestion({ ...send, oauthClient: { clientId: "agent", clientName: "agent" } }),
    ).rejects.toThrow();
    await expect(cards.answerQuestion({ ...send, answer: "Send" })).rejects.toThrow();
    for (const actorUserId of ["a@test.org", "c@test.org"])
      await expect(cards.answerQuestion({ ...send, actorUserId })).rejects.toThrow();
    await expect(cards.answerQuestion({ ...send, mode: "text", answer: "a".repeat(1201) })).rejects.toThrow();
    for (const user of [asker, receiver]) {
      await sql`UPDATE users SET disabled=true WHERE id=${user}`;
      await expect(cards.answerQuestion(send)).rejects.toThrow();
      await sql`UPDATE users SET disabled=false WHERE id=${user}`;
    }
    await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
    await expect(cards.answerQuestion(send)).rejects.toThrow();
    await sql`UPDATE system_settings SET value='{"enabled":true}' WHERE setting_key='multi_user'`;
    await sql`UPDATE folders SET home_user_id=${c!.id} WHERE id='b'`;
    await expect(cards.answerQuestion(send)).rejects.toThrow();
    await sql`UPDATE folders SET home_user_id=${receiver} WHERE id='b'`;
    await sql`UPDATE sessions SET registered_starter_user_id=${c!.id} WHERE session_id='caller'`;
    await expect(cards.answerQuestion(send)).rejects.toThrow(/private assistant/);
    await sql`UPDATE sessions SET registered_starter_user_id=${asker} WHERE session_id='caller'`;
    await sql`UPDATE sessions SET folder_id='b' WHERE session_id='caller'`;
    await expect(cards.answerQuestion(send)).rejects.toThrow(/private assistant/);
    expect((await call("run")).content[0]).toMatchObject({ text: expect.stringContaining("private assistant") });
    await sql`UPDATE sessions SET folder_id='a' WHERE session_id='caller'`;
    turn.mockRejectedValueOnce(new Error("offline"));
    await expect(cards.answerQuestion(send)).rejects.toThrow();
    expect((await open(cardId)).id).toBe(draft.id);
    expect(await deliveries()).toHaveLength(0);
    for (const option of ["Don't send", "Don't answer"]) {
      const other = await start(option);
      let questionId = (await open(other)).id;
      if (option === "Don't send") {
        await cards.answerQuestion({ ...actor, cardId: other, questionId, mode: "text", answer: text });
        questionId = (await open(other)).id;
      }
      await cards.answerQuestion({ ...actor, cardId: other, questionId, mode: "choice", option });
      expect((await cards.getCard(other))!.card.status).toBe("done");
    }
    const edited = await start("edited");
    await cards.answerQuestion({
      ...actor,
      cardId: edited,
      questionId: (await open(edited)).id,
      mode: "text",
      answer: text,
    });
    const original = await open(edited);
    const agent = {
      actorKind: "agent" as const,
      actorSessionId: "assistant",
      cardId: edited,
      title: "Confirm",
      text: "substitute",
      options: ["Send"],
    };
    await cards.askQuestion({ ...agent, questionId: original.id });
    await expect(cards.answerQuestion({ ...send, cardId: edited, questionId: original.id })).rejects.toThrow();
    await cards.askQuestion(agent);
    const [fake] = await sql`SELECT id FROM card_questions WHERE card_id=${edited} AND session_id='assistant'`;
    await expect(cards.answerQuestion({ ...send, cardId: edited, questionId: fake!.id })).rejects.toThrow();
    expect(await deliveries()).toHaveLength(0);
    const presses = await Promise.allSettled([cards.answerQuestion(send), cards.answerQuestion(send)]);
    expect(presses.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(cards.answerQuestion(send)).rejects.toThrow();
    const rows = await deliveries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      target_session_id: "caller",
      delivery_id: "ask-answer:run",
      state: "pending",
    });
    expect(rows[0]!.payload.text).toBe("Approved by Bob, b@test.org\n\n" + text);
    expect(JSON.stringify(rows[0]!.payload)).not.toContain(cardId);
    expect(
      await sql`SELECT user_id FROM steering_delivery_invokers WHERE delivery_id='ask-answer:run'`,
    ).toMatchObject([{ user_id: receiver }]);
    expect(
      await sql`SELECT * FROM session_deliveries WHERE target_session_id IN ('assistant','run')`,
    ).toHaveLength(0);
    const notices = await sql`SELECT payload FROM session_deliveries WHERE target_session_id='coordinator'`;
    expect(notices.length).toBeGreaterThan(0);
    expect(JSON.stringify(notices)).not.toContain("SECRET");
    // No dispatcher ran before restart. Use the real recovery claim and resume policy.
    const arrivals: string[] = [];
    const profile = createProfileUseAccess(
      { resolveSql: async () => sql as never, close: async () => {} },
      vi.fn(),
    );
    await expect(profile.require({ user: "b@test.org" }, "private", "system")).rejects.toThrow();
    for (let i = 0; i < 2; i++) {
      const ledger = new SessionDeliveryRepository(sql);
      await replayPendingImmediateDeliveriesForNode({
        nodeId: "local",
        connectionId: "restart" + i,
        deliveries: ledger,
        profileUse: profile,
        sessionRouter: { routeExistingSessionPendingCommand: async (payload: unknown) => payload } as never,
        sessionBridge: {
          sendPendingCommand: async (cmd: { agentSessionId: string; text: string; delivery_id: string }) => {
            expect(cmd.agentSessionId).toBe("caller");
            arrivals.push(cmd.text);
            await ledger.markDelivered(cmd.delivery_id, "turn");
            return { status: "ok" };
          },
        } as never,
        warn: (message) => {
          throw new Error(message);
        },
      });
    }
    expect(arrivals).toEqual([rows[0]!.payload.text]);
    const audit =
      await sql`SELECT action,user_id,subject_user_id FROM audit_entries WHERE action LIKE 'ask_person.%'`;
    expect(audit.filter((row) => row.action === "ask_person.released")).toHaveLength(1);
    expect(audit.filter((row) => row.action === "ask_person.declined")).toHaveLength(2);
    expect(audit.filter((row) => row.action === "ask_person.refused").length).toBeGreaterThanOrEqual(10);
    for (const entry of audit) expect(entry).toMatchObject({ user_id: receiver, subject_user_id: asker });
    expect((await cards.getCard(cardId))!.card.status).toBe("done");
    expect(JSON.stringify(await sql`SELECT * FROM audit_entries`)).not.toContain("SECRET");
    for (const [language, sendLabel] of [
      ["ko", "보내기"],
      ["ja", "送信"],
      ["zh-Hans", "发送"],
    ] as const) {
      await sql`INSERT INTO user_preferences(email,prefs) VALUES ('b@test.org',${sql.json({ language })})
        ON CONFLICT(email) DO UPDATE SET prefs=EXCLUDED.prefs`;
      const local = await start(language);
      await cards.answerQuestion({
        ...actor,
        cardId: local,
        questionId: (await open(local)).id,
        mode: "text",
        answer: text,
      });
      const preview = await open(local);
      expect(preview.options[0]).toBe(sendLabel);
      expect(preview.text).toContain(text);
    }
  } finally {
    await db.cleanup();
  }
}, 60000);
