import { sessionTools } from "@soulstream/mcp-contract";
import { suggestKnowledge } from "../src/librarian/suggestions.js";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import {
  readCardRouteBody,
  listCardRouteBody,
  mutateCardRouteBody,
  type CardRouteBodyOptions,
} from "../src/cards/card_route_body.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("requires a direct writer and a confirmed versioned Atom write before saving Apply", async () => {
  const db = await openIsolatedPostgres({ max: 5 });
  const sql = db.sql;
  try {
    const email = "writer@example.test",
      issuer = "https://issuer.test",
      url = "https://atom.test";
    const [user] = await sql`INSERT INTO users(email,is_admin) VALUES (${email},false) RETURNING id`;
    const writer = String(user!.id);
    await sql`INSERT INTO users(email,is_admin) VALUES ('maker@example.test',true)`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('home','Home','home',${writer})`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','admin')`;
    await sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url},'test-admin')`;
    const atomId = randomUUID(),
      secret = randomUUID();
    const person = {
      id: randomUUID(),
      email,
      role: "editor",
      access_scope: "branches",
      is_active: true,
      identities: [{ issuer, subject: writer, confirmed: true }],
    };
    let canEdit = true,
      failure = "";
    const place = { node: randomUUID(), card: atomId, name: "Handbook", title: "How to" };
    let node = { id: place.node, card_id: atomId, is_symlink: false, card: { title: place.name }, parent_node_id: randomUUID() };
    let reads = 0;
    const creates: unknown[] = [];
    const updates: unknown[] = [],
      logs: string[] = [];
    vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
      const path = new URL(target).pathname.split("/").pop();
      if (path === "card-access")
        return Response.json({
          cards: [{ card_id: atomId, found: true }],
          readers: [person],
          writers: canEdit ? [person] : [],
        });
      if (path === "people") return Response.json([person]);
      if (path === "keys")
        return Response.json(
          init.method
            ? { ...JSON.parse(String(init.body)), id: randomUUID(), secret, is_active: true, api_managed: true }
            : [],
        );
      if (path !== "mcp") throw Error("Unexpected request");
      const params = JSON.parse(String(init.body)).params;
      if (params.name === "get_node") {
        reads++;
        return Response.json({ result: { content: [{ text: JSON.stringify(node) }] } });
      }
      if (params.name === "create_card") {
        if (failure === "mismatch") return Response.json({ result: { content: [{ text: JSON.stringify({ id: randomUUID(), node_id: randomUUID(), title: place.title, content: "other" }) }] } });
        if (failure === "lost") throw Error(secret);
        creates.push({ key: new Headers(init.headers).get("x-api-key"), ...params });
        return Response.json({ result: { content: [{ text: JSON.stringify({ id: randomUUID(), node_id: randomUUID(), title: place.title, content }) }] } });
      }
      if (failure === "down") throw Error(secret);
      if (failure) return Response.json({ result: { isError: true, content: [{ type: "text", text: failure }] } });
      updates.push({ key: new Headers(init.headers).get("x-api-key"), ...JSON.parse(String(init.body)).params });
      return Response.json({
        result: { content: [{ type: "text", text: JSON.stringify({ id: atomId, version: 5 }) }] },
      });
    });
    const service = new CardControlPlaneService(
      createFolderContentSqlAdapter(sql as unknown as LivePostgresSql),
      { appendEventTx: appendCardEventTx },
      undefined,
      undefined,
      undefined,
      (m) => logs.push(m),
      [],
      undefined,
      undefined,
      undefined,
      {
        suggestionAtom: () => ({
          sql: async () => sql as unknown as LivePostgresSql,
          issuer,
          config: async () => ({ atom_enabled: true, atom_server_url: url }),
        }),
      },
    );
    const routes = {
      cardServiceProvider: async () => service,
      provider: { listFolders: () => sql`SELECT id FROM folders` },
    } as unknown as CardRouteBodyOptions;
    const scope = { restricted: true, policy: await readFolderPolicy(sql as unknown as LivePostgresSql, writer) };
    const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: email };
    await sql`INSERT INTO folders(id,name,kind) VALUES ('knowledge','Knowledge','knowledge')`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Writer') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${writer})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','knowledge','use')`;
    scope.policy = await readFolderPolicy(sql as unknown as LivePostgresSql, writer);
    const content = "Exact proposal\nSecond line",
      reason = "📝".repeat(500);
    async function fixture(folder = "home") {
      const [maker] = await sql`SELECT id FROM users WHERE email='maker@example.test'`;
      const result = await service.createSuggestion(folder, "maker@example.test", "Review", content, reason, {
        sender: String(maker!.id),
        atomId,
        version: 4,
        first: { title: "Review", text: "Apply this suggestion?", options: ["Apply", "Refuse"] },
      });
      const id = result.operation.target_id;
      const [question] = await sql`SELECT id FROM card_questions WHERE card_id=${id}`;
      return { id, questionId: question!.id };
    }
    let current = await fixture();
    const answer = (option: string) =>
      mutateCardRouteBody(
        routes,
        "answer_card_question",
        current.id,
        { questionId: current.questionId, mode: "choice", option, idempotencyKey: randomUUID() },
        () => scope,
        () => actor,
      );
    const state = async () =>
      (
        await sql`SELECT status,answer FROM cards JOIN card_questions ON cards.id=card_id WHERE cards.id=${current.id} AND card_questions.id=${current.questionId}`
      )[0];
    const initial = await state();
    await expect(answer("Maybe")).rejects.toThrow(/Apply|선택지/);
    const { findMcpTool } = await import("../src/mcp/tool_executor.js");
    expect(findMcpTool("answer_card_question")).toBeUndefined();
    await expect(
      service.answerQuestion({ ...actor, cardId: current.id, questionId: current.questionId, answer: "Maybe" }),
    ).rejects.toThrow(/Apply|선택지/);
    await sql`UPDATE cards SET archived=true WHERE id=${current.id}`;
    await expect(answer("Apply")).rejects.toThrow();
    await sql`UPDATE cards SET archived=false WHERE id=${current.id}`;
    for (const option of ["Apply", "Refuse"]) {
      for (const other of [
        { ...actor, auditChannel: "mcp" as const },
        { ...actor, actorKind: "agent" as const, actorSessionId: "agent" },
        { ...actor, oauthClient: { clientId: "app", clientName: "App" } },
      ]) {
        await expect(
          mutateCardRouteBody(
            routes,
            "answer_card_question",
            current.id,
            { questionId: current.questionId, answer: option, idempotencyKey: randomUUID() },
            () => ({ restricted: false, allowedFolderIds: [] }),
            () => other as typeof actor,
          ),
        ).rejects.toThrow();
        await expect(
          service.answerQuestion({
            ...(other as typeof actor),
            cardId: current.id,
            questionId: current.questionId,
            answer: option,
          }),
        ).rejects.toThrow();
      }
    }
    canEdit = false;
    for (const option of ["Apply", "Refuse"]) await expect(answer(option)).rejects.toThrow(/edit/);
    canEdit = true;
    for (failure of ["down", "VersionConflict: expected version 4", "denied"])
      await expect(answer("Apply")).rejects.toThrow(failure.startsWith("Version") ? /changed since/ : /Atom/);
    failure = "";
    await sql`UPDATE atom_person_keys SET admin_off_at=now() WHERE user_id=${writer}`;
    await expect(answer("Apply")).rejects.toThrow(/Atom/);
    await sql`UPDATE atom_person_keys SET admin_off_at=NULL WHERE user_id=${writer}`;
    await sql`UPDATE cards SET request='edited' WHERE id=${current.id}`;
    await expect(answer("Apply")).rejects.toThrow(/edited/);
    await sql`UPDATE cards SET request=${content} WHERE id=${current.id}`;
    expect(await state()).toEqual(initial);
    expect(updates).toHaveLength(0);
    const concurrent = await Promise.allSettled([answer("Apply"), answer("Apply")]);
    expect(concurrent.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const applied = concurrent;
    expect(await state()).toEqual({ status: "done", answer: "Apply" });
    current = await fixture();
    const refused = await answer("Refuse");
    expect(await state()).toEqual({ status: "done", answer: "Refuse" });
    expect(updates).toEqual([
      {
        key: secret,
        name: "update_card",
        arguments: { card_id: atomId, content, expected_version: 4, edit_reason: reason },
      },
    ]);
    current = await fixture("knowledge");
    await answer("Apply");
    expect(await state()).toEqual({ status: "done", answer: "Apply" });
    expect(updates).toHaveLength(2);
    current = await fixture("knowledge");
    const ordinaryQuestion = randomUUID();
    await sql`INSERT INTO card_questions(id,card_id,title,text,options)
      VALUES (${ordinaryQuestion},${current.id},'Follow-up','Clarify this proposal?',${sql.json(['Yes', 'No'])})`;
    await mutateCardRouteBody(
      routes,
      "answer_card_question",
      current.id,
      { questionId: ordinaryQuestion, mode: "choice", option: "Yes", idempotencyKey: randomUUID() },
      () => scope,
      () => actor,
    );
    expect(await sql`SELECT answer FROM card_questions WHERE id=${ordinaryQuestion}`).toEqual([{ answer: "Yes" }]);
    expect(await sql`SELECT answer FROM card_questions WHERE id=${current.questionId}`).toEqual([{ answer: null }]);
    expect(updates).toHaveLength(2);
    const audit =
      await sql`SELECT * FROM audit_entries WHERE action IN ('suggestion.applied','suggestion.refused') ORDER BY occurred_at`;
    expect(audit.map((a) => a.action)).toEqual(["suggestion.applied", "suggestion.refused", "suggestion.applied"]);
    for (const row of audit) expect(row).toMatchObject({ user_id: writer, reason: atomId, item_title: null });

    // The original approval still belongs to the existing Atom card after an edit.
    await sql`UPDATE card_questions SET text='Revised approval', revised_at=now() WHERE id=${current.questionId}`;
    const pending = await state();
    await expect(answer("Apply")).rejects.toThrow(/question was edited.*Nothing was saved.*Refuse.*new suggestion/);
    expect(await state()).toEqual(pending);
    expect(pending!.answer).toBeNull();
    expect(await sql`SELECT item_id FROM audit_entries WHERE item_id=${current.id} AND action='suggestion.applied'`).toHaveLength(0);
    await answer("Refuse");
    expect(await state()).toEqual({ status: "done", answer: "Refuse" });
    expect(updates).toHaveLength(2);

    async function propose() {
      const result = await service.createSuggestion("home", email, "Review", content, reason, {
        sender: writer, place, first: { title: "Review", text: "Save?", options: ["Apply", "Refuse"] },
      });
      const id = result.operation.target_id;
      const [q] = await sql`SELECT id FROM card_questions WHERE card_id=${id}`;
      current = { id, questionId: q!.id };
    }
    await propose();
    const followup = randomUUID();
    await sql`INSERT INTO card_questions(id,card_id,title,text,options)
      VALUES (${followup},${current.id},'More','Clarify?',${sql.json(['Yes', 'No'])})`;
    await mutateCardRouteBody(routes, "answer_card_question", current.id,
      { questionId: followup, mode: "choice", option: "Yes", idempotencyKey: randomUUID() }, () => scope, () => actor);
    expect(await sql`SELECT answer FROM card_questions WHERE id=${followup}`).toEqual([{ answer: "Yes" }]);
    const before = await state();
    for (const option of ["Apply", "Refuse"]) {
      for (const other of [{ ...actor, actorKind: "agent" as const, actorSessionId: "team" },
        { ...actor, oauthClient: { clientId: "app", clientName: "App" } }]) {
        await expect(service.answerQuestion({ ...other, cardId: current.id, questionId: current.questionId, answer: option })).rejects.toThrow();
      }
      canEdit = false;
      await expect(answer(option)).rejects.toThrow(/edit/);
      canEdit = true;
    }
    node.card.title = "Renamed";
    await expect(answer("Apply")).rejects.toThrow(/new suggestion/);
    node.card.title = place.name;
    node.id = randomUUID();
    await expect(answer("Apply")).rejects.toThrow(/gone/);
    node.id = place.node;
    await sql`UPDATE atom_person_keys SET admin_off_at=now() WHERE user_id=${writer}`;
    await expect(answer("Apply")).rejects.toThrow();
    await sql`UPDATE atom_person_keys SET admin_off_at=NULL WHERE user_id=${writer}`;
    await sql`UPDATE cards SET request='edited' WHERE id=${current.id}`;
    await expect(answer("Apply")).rejects.toThrow(/edited/);
    await sql`UPDATE cards SET request=${content} WHERE id=${current.id}`;
    for (const field of ["title", "node"]) {
      const edited = { ...place, [field]: randomUUID() };
      await sql`UPDATE cards SET external_refs=jsonb_set(external_refs,'{0,place}',${sql.json(edited)}) WHERE id=${current.id}`;
      await expect(answer("Apply")).rejects.toThrow(/edited/);
    }
    await sql`UPDATE cards SET external_refs=jsonb_set(external_refs,'{0,place}',${sql.json(place)}) WHERE id=${current.id}`;
    failure = "mismatch";
    await expect(answer("Apply")).rejects.toThrow(/already/);
    failure = "lost";
    await expect(answer("Apply")).rejects.toThrow(/already/);
    failure = "";
    expect(await state()).toEqual(before);
    node.parent_node_id = randomUUID();
    const saved = await answer("Apply");
    expect(await state()).toEqual({ status: "done", answer: "Apply" });
    await propose();
    await sql`UPDATE card_questions SET revised_at=now(), options=${sql.json(["Other","Refuse"])} WHERE id=${current.questionId}`;
    const count = reads;
    await expect(answer("Apply")).rejects.toThrow(/edited/);
    await expect(answer("Other")).rejects.toThrow(/edited/);
    expect(reads).toBe(count);
    expect((await state())!.answer).toBeNull();
    await answer("Refuse");
    expect(await state()).toEqual({ status: "done", answer: "Refuse" });
    expect(creates).toEqual([{ key: secret, name: "create_card", arguments: {
      title: place.title, content, parent_node_id: place.node, card_type: "knowledge",
    } }]);
    expect(
      JSON.stringify([saved, applied, refused, logs, await sql`SELECT * FROM cards`, await sql`SELECT * FROM audit_entries`]),
    ).not.toContain(secret);
  } finally {
    vi.unstubAllGlobals();
    await db.cleanup();
  }
}, 60000);

it("attributes one card to the identified person, protects private proposals and serializes both limits", async () => {
  const db = await openIsolatedPostgres({ max: 6 });
  const sql = db.sql;
  const live = sql as unknown as LivePostgresSql;
  try {
    const { executeMcpTool } = await import("../src/mcp/tool_executor.js");
    const issuer = "https://issuer.test",
      url = "https://atom.test";
    const [a, b, c, d] = await sql<{ id: string }[]>`INSERT INTO users(email,is_admin) VALUES
      ('a@test.local',false),('b@test.local',true),('c@test.local',false),('d@test.local',false) RETURNING id`;
    const sender = a!.id,
      admin = b!.id,
      editor = c!.id,
      other = d!.id;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('knowledge','Knowledge','knowledge',null),
      ('private','Private','normal',null),('editor','Editor','home',${editor}),('lib','Lib','normal',null)`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${admin})`;
    await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,registered_starter_user_id,pas_kind) VALUES
      ('one','agent','private',${sender},${sender},null),('admin','agent','private',${admin},${admin},null),
      ('team','agent','lib',${admin},null,'team')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','admin')`;
    await sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url},'test-admin')`;
    const all = (await sql`SELECT id FROM users`).map((u) => String(u.id));
    let readers = all,
      writers = [editor],
      fail = "";
    const identities = (ids: string[]) =>
      ids.map((subject) => ({ id: randomUUID(), email: "a@test.local", role: "editor", access_scope: "branches", is_active: true, identities: [{ issuer, subject, confirmed: true }] }));
    const people = identities(all);
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const path = new URL(url).pathname.split("/").pop();
      if (path === "people") return Response.json(people);
      if (path === "keys") return Response.json(init.method === "POST" ? { ...JSON.parse(String(init.body)), id: randomUUID(), secret: "test-person-key", is_active: true, api_managed: true } : []);
      if (path === "mcp") {
        const { params } = JSON.parse(String(init.body));
        if (params.name === "get_node") return Response.json({ result: { content: [{ text: JSON.stringify({
          id: params.arguments.node_id, card_id: sourceId, is_symlink: fail === "link", card: { title: "Parent" },
        }) }] } });
        expect(params.name).toBe("get_card");
        return Response.json({ result: { content: [{ text: JSON.stringify({ id: params.arguments.card_id, title: "Source title" }) }] } });
      }
      if (fail === "down") throw Error("offline");
      const { card_ids } = JSON.parse(String(init.body));
      return Response.json({
        cards: card_ids.map((card_id: string) => ({ card_id, found: fail !== "unknown" })),
        readers: identities(readers),
        writers: identities(writers),
      });
    });
    const service = new CardControlPlaneService(createFolderContentSqlAdapter(live), {
      appendEventTx: appendCardEventTx,
    });
    const host = {
      cards: { cardServiceProvider: async () => service },
      librarian: { issuer, sql: async () => live, config: async () => ({ atom_enabled: true, atom_server_url: url }) },
      teamSearch: { sql: live },
    } as unknown as import("../src/mcp/types.js").McpHostOptions;
    const change = {
      atom_card_id: randomUUID(),
      expected_version: 3,
      body: "  private text\n",
      reason: "📝".repeat(500),
    };
    const sourceId = randomUUID();
    const fresh = { title: "Public", body: "Public text", reason: "New" };
    const call = (args: object = change, callerSessionId = "one", principal: "internal" | "external" = "internal") =>
      executeMcpTool(host, "suggest_knowledge", args as Record<string, unknown>, {
        principal,
        callerSessionId,
        nodeId: "one",
      });
    expect((await call()).isError).toBe(true);
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Sender') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${sender}),(${role!.id},'user',${other})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','knowledge','use')`;
    await sql`UPDATE system_settings SET value='{}' WHERE setting_key='multi_user'`;
    expect((await call(fresh)).isError).toBe(true);
    await sql`UPDATE system_settings SET value='{"enabled":true}' WHERE setting_key='multi_user'`;
    expect((await call({ ...fresh, body: "x".repeat(8001) })).isError).toBe(true);
    expect((await call({ ...change, title: "mixed" })).isError).toBe(true);
    expect((await call(change, "team")).isError).toBe(true);
    expect((await call(change, "one", "external")).isError).toBe(true);
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids) VALUES ('session','one',ARRAY[${admin}]::uuid[],'{}')`;
    expect((await call()).isError).toBe(true);
    await sql`DELETE FROM steering_launch_invokers WHERE launch_id='one'`;
    await sql`UPDATE users SET disabled=true WHERE id=${sender}`;
    expect((await call()).isError).toBe(true);
    await sql`UPDATE users SET disabled=false WHERE id=${sender}`;
    readers = [];
    const hidden = await call();
    fail = "unknown";
    expect(await call()).toEqual(hidden);
    fail = "down";
    expect((await call()).isError).toBe(true);
    fail = "";
    expect(await sql`SELECT id FROM cards`).toHaveLength(0);
    readers = [sender, editor];
    const oversized = { ...change, reason: change.reason + "x" };
    const schema = sessionTools.suggest_knowledge.config.inputSchema.reason;
    expect(schema.parse(change.reason)).toBe(change.reason);
    expect(schema.safeParse(oversized.reason).success).toBe(false);
    expect((await call(oversized)).isError).toBe(true);
    const direct = await suggestKnowledge(host, oversized, {principal: "internal", callerSessionId: "one", nodeId: "one"});
    expect(direct.isError).toBe(true);
    expect(await sql`SELECT id FROM cards`).toHaveLength(0);
    const proposal = { ...fresh, place_node_id: randomUUID() };
    for (const bad of [fresh, { ...proposal, ...change }, { ...proposal, title: "x".repeat(51) }])
      expect((await call(bad)).isError).toBe(true);
    fail = "link";
    expect(JSON.stringify(await call(proposal))).toContain("original");
    readers = [];
    fail = "";
    const denied = await call(proposal);
    fail = "unknown";
    expect(await call(proposal)).toEqual(denied);
    fail = "";
    readers = [sender, editor];
    writers = [];
    expect(JSON.stringify(await call(proposal))).toContain("needs an editor home");
    expect(await sql`SELECT id FROM cards`).toHaveLength(0);
    writers = [editor];
    const proposals = await Promise.all([call(proposal), call(proposal)]);
    expect(proposals.filter(r => !r.isError).map(r => r.structuredContent)).toEqual([{ saved: true }]);
    const [privateCard] = await sql`SELECT * FROM cards WHERE folder_id='editor'`;
    const [q] = await sql`SELECT text FROM card_questions WHERE card_id=${privateCard!.id}`;
    for (const value of ["Parent", fresh.title, proposal.place_node_id]) expect(q!.text).toContain(value);
    const otherPolicy = await readFolderPolicy(live, other);
    await expect(readCardRouteBody({ cardServiceProvider: async () => service, provider: { listFolders: () => sql`SELECT id FROM folders` } } as unknown as CardRouteBodyOptions,
      privateCard!.id, () => ({ restricted: true, policy: otherPolicy }))).rejects.toMatchObject({ statusCode: 403 });
    const { listSuggestions } = await import("../src/librarian/suggestions.js");
    const read = vi.fn(async () => false);
    expect((await listSuggestions(live, read, Date.now()+5000)).suggestions).toEqual([]);
    expect(read).toHaveBeenCalledWith(sourceId, expect.any(Number));
    await sql`UPDATE cards SET status='done' WHERE id=${privateCard!.id}`;
    readers = [sender, editor];
    const pair = await Promise.all([call(), call()]);
    expect(
      pair.filter((r) => !r.isError),
      JSON.stringify(pair),
    ).toHaveLength(1);
    expect(pair.find((r) => !r.isError)?.structuredContent).toEqual({ saved: true });
    const [card] = await sql`SELECT * FROM cards WHERE status<>'done'`;
    expect(card).toMatchObject({
      folder_id: "editor",
      created_by_user_id: sender,
      request: change.body,
      brief: change.reason,
      external_refs: [{ system: "atom", kind: "suggestion", id: change.atom_card_id, version: 3 }],
    });
    const scope = { restricted: true, policy: await readFolderPolicy(live, other) };
    const routes = {
      cardServiceProvider: async () => service,
      provider: { listFolders: () => sql`SELECT id FROM folders` },
    } as unknown as CardRouteBodyOptions;
    const adminRead = await readCardRouteBody(routes, card!.id, () => ({ restricted: false, allowedFolderIds: [] }));
    expect(adminRead).toMatchObject({ card: { request: change.body } });
    await expect(readCardRouteBody(routes, card!.id, () => scope)).rejects.toMatchObject({ statusCode: 403 });
    expect((await listCardRouteBody(routes, { limit: "20" }, () => scope)).cards).toHaveLength(0);
    expect((await call()).isError).toBe(true);
    writers = [];
    const another = { ...change, atom_card_id: randomUUID() };
    expect(JSON.stringify(await call(another))).toContain("needs an editor home");
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('librarian','{"session_id":"team"}','admin')`;
    expect((await call(another)).isError).toBeTruthy();
    expect(await sql`SELECT id FROM cards WHERE folder_id='lib'`).toHaveLength(0);
    const [question] = await sql`SELECT text FROM card_questions WHERE card_id=${card!.id}`;
    expect(question!.text).toContain("Title: Source title");
    expect(question!.text).toContain(change.atom_card_id);
    expect(question!.text).toContain("Base version: 3");
    readers = all;
    expect((await call(proposal)).structuredContent).toHaveProperty("card_id");
    expect(await sql`SELECT id FROM cards WHERE folder_id='knowledge'`).toHaveLength(1);
    await sql`UPDATE cards SET status='done' WHERE folder_id='knowledge'`;
    expect((await call(fresh, "admin")).isError).toBeTruthy();
    const distinct = () => call({ ...change, atom_card_id: randomUUID() });
    for (let i = 0; i < 18; i++) expect((await distinct()).isError).toBeFalsy();
    expect((await Promise.all([distinct(), distinct()])).filter((r) => !r.isError)).toHaveLength(1);
    expect(await sql`SELECT id FROM cards WHERE status<>'done' AND created_by_user_id=${sender}`).toHaveLength(20);
    expect(
      await sql`SELECT item_id FROM audit_entries WHERE action='suggestion.sent' AND user_id=${sender} AND item_title IS NULL`,
    ).toHaveLength(22);
    expect((await call({ ...proposal, title: "One too many" })).isError).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    await db.cleanup();
  }
}, 60000);
