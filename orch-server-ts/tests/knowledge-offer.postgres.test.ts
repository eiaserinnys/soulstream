import Fastify from "fastify";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { registerBoardHttpAudit } from "../src/audit/board_http_audit.js";
import { createAuditWriter } from "../src/audit/audit_writer.js";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { mutateCardRouteBody, type CardRouteBodyOptions } from "../src/cards/card_route_body.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("offers a private answer and binds Save to the displayed destination", async () => {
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
    const [second] = await sql<
      { id: string; email: string }[]
    >`INSERT INTO users(email,is_admin) VALUES ('second@example.test',false) RETURNING id,email`;
    const secondId = second!.id,
      secondKey = randomUUID();
    const calls: { name: string; key: string | null }[] = [];
    const others = (await sql`SELECT id,email FROM users WHERE id<>${writer}`).map((u) => ({
      ...person,
      id: randomUUID(),
      email: u.email,
      identities: [{ issuer, subject: u.id, confirmed: true }],
    }));
    let privatePlace = false,
      canEdit = true,
      failure = "";
    const place = { node: randomUUID(), card: atomId, name: "Handbook", title: "How to" };
    let node = {
      id: place.node,
      card_id: atomId,
      is_symlink: false,
      card: { title: place.name },
      parent_node_id: randomUUID(),
    };
    let atomRequests = 0;
    let reads = 0;
    const creates: unknown[] = [];
    let createAttempts = 0;
    const logs: string[] = [];
    vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
      atomRequests++;
      const path = new URL(target).pathname.split("/").pop();
      if (path === "card-access" && failure === "access") return new Response(null, { status: 503 });
      if (path === "card-access")
        return Response.json({
          cards: [{ card_id: atomId, found: true }],
          readers: privatePlace ? [person, ...others.filter((other) => other.email === second!.email)] : [person, ...others],
          writers: canEdit ? [person, ...others] : others,
        });
      if (path === "people") return Response.json([person, ...others]);
      if (path === "keys")
        return Response.json(
          init.method
            ? {
                ...JSON.parse(String(init.body)),
                id: randomUUID(),
                secret: JSON.parse(String(init.body)).owner_user_id === person.id ? secret : secondKey,
                is_active: true,
                api_managed: true,
              }
            : [],
        );
      if (path !== "mcp") throw Error("Unexpected request");
      const params = JSON.parse(String(init.body)).params;
      calls.push({ name: params.name, key: new Headers(init.headers).get("x-api-key") });
      if (params.name === "search_cards" || params.name === "compile_subtree")
        return Response.json({
          result: {
            content: [
              {
                type: "text",
                text:
                  params.name === "search_cards"
                    ? "[]"
                    : params.arguments.titles_only
                      ? "├── Guide <!-- node:guide card:card depth:1 chars:10 -->"
                      : "Skill prompt",
              },
            ],
          },
        });
      if (params.name === "get_node") {
        reads++;
        return Response.json({ result: { content: [{ text: JSON.stringify(node) }] } });
      }
      if (params.name === "create_card") {
        createAttempts++;
        if (failure === "lost") throw Error(secret);
        creates.push({ key: new Headers(init.headers).get("x-api-key"), ...params });
        return Response.json({
          result: {
            content: [
              {
                text: JSON.stringify({
                  id: randomUUID(),
                  node_id: randomUUID(),
                  title: place.title,
                  content: params.arguments.content,
                }),
              },
            ],
          },
        });
      }
      throw Error("Unexpected Atom method");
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
    const live = sql as unknown as LivePostgresSql;
    const { executeMcpTool } = await import("../src/mcp/tool_executor.js");
    const { listSuggestions } = await import("../src/librarian/suggestions.js");
    const refused = vi.fn();
    const atom = { issuer, sql: async () => live, config: async () => ({ atom_enabled: true, atom_server_url: url }) };
    const host = {
      cards: routes,
      librarian: atom,
      teamSearch: { sql: live, atom },
      audit: { recordRefusal: refused },
    } as unknown as import("../src/mcp/types.js").McpHostOptions;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${writer})`;
    const mainSession: string = randomUUID();
    await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,registered_starter_user_id,pas_kind,agent_owner_user_id) VALUES
    (${mainSession},'agent','home',${writer},${writer},'main',${writer}),('team','agent','home',${writer},${writer},'team',null)`;
    await sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id='team'`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('coordinator','{"session_id":"team"}','admin')`;
    const source = randomUUID();
    await sql`INSERT INTO cards(id,folder_id,title,position_key,status,created_by_user_id) VALUES (${source},'home','Finished','x','done',${writer})`;
    const args = {
      card_id: source,
      title: place.title,
      place_node_id: place.node,
      body: "Exact answer",
      reason: "Useful",
    };
    const call = (card_id = source, callerSessionId = mainSession, principal: "internal" | "external" = "internal") =>
      executeMcpTool(host, "offer_knowledge", { ...args, card_id }, { principal, callerSessionId, nodeId: "one" });
    const content = args.body + "\n\n[/?card=" + source + "](/?card=" + source + ")";
    const offer = async () => {
      const result = await call();
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const [q] =
        await sql`SELECT q.id,c.id AS card,q.text,c.request FROM cards c JOIN card_questions q ON c.id=q.card_id WHERE q.answer IS NULL AND c.folder_id='home' ORDER BY c.number DESC`;
      expect(q!.request).toBe(content);
      expect(q!.text).toContain(place.title);
      expect(q!.text).toContain(place.name);
      expect(q!.text).toContain(canEdit ? "saved directly" : "sent as a suggestion");
      return { id: String(q!.card), questionId: String(q!.id) };
    };
    let current = await offer();
    const app = Fastify();
    const audit = createAuditWriter(live, vi.fn());
    const readAudit = { recordRead: audit.recordItemRead };
    try {
      registerBoardHttpAudit(app, readAudit as Parameters<typeof registerBoardHttpAudit>[1]);
      registerCardRoutes(app, {
        ...routes,
        nodeCredentials: null,
        environment: "test",
        accessProvider: { resolveAccess: () => scope },
        resolveDashboardUserId: () => email,
      } as Parameters<typeof registerCardRoutes>[1]);
      const response = await app.inject({ method: "GET", url: "/api/cards/" + current.id });
      expect(response.statusCode, response.body).toBe(200);
      const read = await executeMcpTool(
        {
          ...host,
          cards: { ...host.cards, resolveAccess: async () => scope },
          audit: { ...host.audit, ...readAudit },
        } as typeof host,
        "get_card",
        { card_id: current.id },
        { principal: "internal", callerSessionId: mainSession, nodeId: "one" },
      );
      expect(read.isError, JSON.stringify(read)).not.toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      await app.close();
      await audit.close();
    }
    const entries =
      await sql`SELECT channel,item_title FROM audit_entries WHERE action='card.read' AND item_id=${current.id} ORDER BY channel`;
    expect.soft(entries).toEqual([
      { channel: "mcp", item_title: "Save this answer?" },
      { channel: "web", item_title: "Save this answer?" },
    ]);
    expect(
      await sql`SELECT delivery_id FROM session_deliveries WHERE delivery_id=${"card:" + current.id + ":created"}`,
    ).toEqual([]);
    const answer = (option: string, answeringActor: typeof actor & Pick<import("../src/cards/control_plane/card_types.js").FolderActorParams, "auditChannel" | "oauthClient"> = actor, mode: "choice" | "text" = "choice") =>
      mutateCardRouteBody(
        routes,
        "answer_card_question",
        current.id,
        { questionId: current.questionId, mode, ...(mode === "choice" ? { option } : { answer: option }), idempotencyKey: randomUUID() },
        () => scope,
        () => answeringActor,
      );
    expect(reads).toBe(1);
    expect(createAttempts).toBe(0);
    expect((await listSuggestions(live, async () => true, Date.now() + 5000)).suggestions).toEqual([]);
    const beforeRefusals = atomRequests;
    const admin = others.find((other) => other.email === "maker@example.test")!;
    await expect(answer("Save", { ...actor, actorUserId: admin.email, auditChannel: "desktop" })).rejects.toThrow(/new offer/);
    await expect(answer("Save", { ...actor, auditChannel: "mcp" })).rejects.toThrow(/new offer/);
    await expect(answer("Save", { ...actor, oauthClient: { clientId: "offer-app", clientName: "Offer App" } })).rejects.toThrow(/new offer/);
    await expect(answer("Save", { ...actor, auditChannel: "app" }, "text")).rejects.toThrow(/new offer/);
    expect(atomRequests).toBe(beforeRefusals);
    const refusals = await sql`SELECT channel,user_id,subject_user_id,source_client_id FROM audit_entries
      WHERE item_id=${current.id} AND action='knowledge.refused'`;
    expect(refusals).toHaveLength(4);
    expect(refusals).toEqual(expect.arrayContaining([
      { channel: "desktop", user_id: admin.identities[0]!.subject, subject_user_id: writer, source_client_id: null },
      { channel: "mcp", user_id: writer, subject_user_id: writer, source_client_id: null },
      { channel: "web", user_id: writer, subject_user_id: writer, source_client_id: "offer-app" },
      { channel: "app", user_id: writer, subject_user_id: null, source_client_id: null },
    ]));
    failure = "access";
    await expect(answer("Save")).rejects.toThrow(/Try Save again/);
    failure = "";
    node.parent_node_id = randomUUID();
    await Promise.allSettled([answer("Save"), answer("Save")]);
    expect(creates).toEqual([
      {
        key: secret,
        name: "create_card",
        arguments: { parent_node_id: place.node, card_type: "knowledge", title: place.title, content },
      },
    ]);
    current = await offer();
    failure = "lost";
    for (let i = 0; i < 2; i++) await expect(answer("Save")).rejects.toThrow(/Check the place/);
    expect(createAttempts).toBe(2);
    failure = "";
    await answer("Don't save");
    current = await offer();
    canEdit = false;
    await expect(answer("Save")).rejects.toThrow(/new offer/);
    canEdit = true;
    node.card.title = "Changed";
    await expect(answer("Save")).rejects.toThrow(/new offer/);
    node.card.title = place.name;
    node.card_id = randomUUID();
    await expect(answer("Save")).rejects.toThrow(/new offer/);
    node.card_id = atomId;
    node.is_symlink = true;
    await expect(answer("Save")).rejects.toThrow(/new offer/);
    node.is_symlink = false;
    await sql`UPDATE cards SET title='Changed' WHERE id=${current.id}`;
    await expect(answer("Save")).rejects.toThrow(/new offer/);
    await sql`UPDATE cards SET title='Save this answer?' WHERE id=${current.id}`;
    await sql`UPDATE cards SET request='Changed' WHERE id=${current.id}`;
    await expect(answer("Save")).rejects.toThrow(/new offer/);
    await answer("Don't save");
    current = await offer();
    await sql`UPDATE card_questions SET revised_at=now(),revision=2,text='Edited' WHERE id=${current.questionId}`;
    await answer("Save");
    expect(createAttempts).toBe(2);
    canEdit = false;
    privatePlace = true;
    const unplaceable = await call();
    expect(unplaceable.isError).toBe(true);
    expect(JSON.stringify(unplaceable)).toContain("needs an editor home");
    expect(await sql`SELECT id FROM card_questions WHERE answer IS NULL AND withdrawn_at IS NULL`).toEqual([]);
    privatePlace = false;
    current = await offer();
    privatePlace = true;
    await expect(answer("Save")).rejects.toThrow(/needs an editor home/);
    privatePlace = false;

    const seeded = Array.from({ length: 20 }, () => randomUUID());
    const ref = { system: "atom", kind: "suggestion", place: { node: place.node, title: place.title } };
    const seedSuggestion = (id: string, title: string) => sql`INSERT INTO cards
      (id,folder_id,title,position_key,status,created_by_user_id,external_refs)
      VALUES (${id},'knowledge','Open','V','todo',${writer},${sql.json([{ ...ref, place: { ...ref.place, title } }])})`;
    await seedSuggestion(seeded[0]!, place.title);
    await expect(answer("Save")).rejects.toThrow(/open suggestion already exists/);
    await sql`DELETE FROM cards WHERE id=${seeded[0]!}`;
    for (const id of seeded) await seedSuggestion(id, id);
    await expect(answer("Save")).rejects.toThrow(/20 open suggestions/);
    await sql`DELETE FROM cards WHERE id=ANY(${seeded}::text[])`;
    await answer("Save", { ...actor, auditChannel: "app" });
    expect(await sql`SELECT channel,user_id FROM audit_entries WHERE action='knowledge.suggested' AND item_id=${current.id}`)
      .toEqual([{ channel: "app", user_id: writer }]);
    expect((await listSuggestions(live, async () => true, Date.now() + 5000)).suggestions).toMatchObject([
      { place: { title: place.title, node: place.node }, body: content },
    ]);
    expect(createAttempts).toBe(2);
    expect(
      (
        await executeMcpTool(host, "offer_knowledge", args, {
          principal: "internal",
          callerSessionId: null,
          nodeId: "one",
        })
      ).isError,
    ).toBe(true);
    expect((await call(source, "team")).isError).toBe(true);
    expect((await call(source, mainSession, "external")).isError).toBe(true);
    await sql`UPDATE cards SET status='todo' WHERE id=${source}`;
    expect((await call()).isError).toBe(true);
    await sql`UPDATE cards SET status='done',created_by_user_id=${others[0]!.identities[0]!.subject} WHERE id=${source}`;
    expect((await call()).isError).toBe(true);
    await sql`UPDATE cards SET created_by_user_id=${writer} WHERE id=${source}`;
    await sql`UPDATE sessions SET execution_registration_id='r' WHERE session_id=${mainSession}`;
    await sql`INSERT INTO steering_active_turns VALUES (${mainSession},'r','turn',ARRAY['notice'],true)`;
    expect((await call()).isError).toBe(true);
    await sql`DELETE FROM steering_active_turns WHERE session_id=${mainSession}`;
    expect(refused).toHaveBeenCalledWith(expect.objectContaining({ action: "knowledge.refused", userId: writer }));
    expect(JSON.stringify(refused.mock.calls)).not.toContain(args.reason);
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('other','Other','home',${secondId})`;
    await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,registered_starter_user_id,pas_kind,agent_owner_user_id) VALUES ('two','agent','other',${secondId},${secondId},'extra',${secondId})`;
    const otherPolicy = await readFolderPolicy(live, secondId);
    const { CardMcpReadService } = await import("../src/cards/card_mcp_read.js");
    const search = new CardMcpReadService(createFolderContentSqlAdapter(live));
    const { personalSkills } = await import("../src/skills/personal_skills.js");
    const { searchAtom } = await import("../src/search/team_atom.js");
    canEdit = true;
    for (const [id, session, key, folder, address] of [
      [writer, mainSession, secret, "home", email],
      [secondId, "two", secondKey, "other", second!.email],
    ] as const) {
      const start = calls.length;
      await sql`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${randomUUID()},${id})`;
      const local = randomUUID();
      await sql`INSERT INTO cards(id,folder_id,title,position_key,status,created_by_user_id) VALUES (${local},${folder},'Finished','V','done',${id})`;
      const context = { principal: "internal" as const, callerSessionId: session, nodeId: "one" };
      const found = await searchAtom(host.teamSearch!, "Guide", async () => ({ id }), new AbortController().signal);
      const skills = await personalSkills(host, context, { query: "Guide" });
      if (!skills?.readBody) throw Error("Missing personal skills");
      const prompt = await skills.readBody("personal:guide");
      expect(prompt.markdown).toBe("Skill prompt");
      const offered = await call(local, session);
      expect(offered.isError).not.toBe(true);
      const [question] =
        await sql`SELECT q.id,q.card_id FROM card_questions q JOIN cards c ON c.id=q.card_id WHERE c.folder_id=${folder} AND q.answer IS NULL ORDER BY c.number DESC`;
      if (id === writer)
        expect((await search.searchCards({ query: place.title, limit: 10 }, otherPolicy.visible)).results).toEqual([]);
      const policy = await readFolderPolicy(live, id);
      const saved = await mutateCardRouteBody(
        routes,
        "answer_card_question",
        String(question!.card_id),
        { questionId: question!.id, mode: "choice", option: "Save", idempotencyKey: randomUUID() },
        () => ({ restricted: true, policy }),
        () => ({ ...actor, actorUserId: address }),
      );
      expect(calls.slice(start)).toEqual(
        ["search_cards", "compile_subtree", "compile_subtree", "get_node", "get_node", "create_card"].map((name) => ({
          name,
          key,
        })),
      );
      const outputs = JSON.stringify([found, prompt, offered, saved, logs, await sql`SELECT * FROM audit_entries`]);
      for (const value of [secret, secondKey]) expect(outputs).not.toContain(value);
    }
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids) VALUES ('session',${"ask:" + mainSession},ARRAY[${secondId}]::uuid[],'{}')`;
    expect((await call()).isError).toBe(true);
    await sql`DELETE FROM steering_launch_invokers WHERE launch_id=${"ask:" + mainSession}`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${secondId})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','home','view')`;
    expect((await call()).isError).toBe(true);
    await sql`DELETE FROM role_entries WHERE resource_id='home'`;
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids)
      await sql`INSERT INTO cards(id,folder_id,title,position_key,status,created_by_user_id) VALUES (${id},'home','Finished','V','done',${writer})`;
    expect((await Promise.all([call(), call()])).filter((r) => !r.isError)).toHaveLength(1);
    expect((await Promise.all(ids.map((id) => call(id)))).filter((r) => !r.isError)).toHaveLength(2);
    const audits = await sql`SELECT action,item_title FROM audit_entries WHERE item_id=${current.id}`;
    expect(audits.map((row) => row.action)).toContain("knowledge.suggested");
    const events = await sql`SELECT * FROM audit_entries WHERE action LIKE 'knowledge.%'`;
    expect(events.map((row) => row.action)).toEqual(
      expect.arrayContaining(["knowledge.offered", "knowledge.declined", "knowledge.saved"]),
    );
    for (const field of [args.body, args.title, args.reason]) expect(JSON.stringify(events)).not.toContain(field);
    expect(audits.every((row) => row.item_title === null)).toBe(true);
    expect(JSON.stringify([logs, await sql`SELECT * FROM audit_entries`])).not.toContain(secret);
  } finally {
    vi.unstubAllGlobals();
    await db.cleanup();
  }
}, 60000);
