import { registerFolderWorkspaceRoutes } from "../src/folders/folder_workspace_routes.js";
import Fastify from "fastify";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { mutateCardRouteBody, type CardRouteBodyOptions } from "../src/cards/card_route_body.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("keeps a team question private until approval and delivers one reply", async () => {
  const app = Fastify();
  const db = await openIsolatedPostgres({ max: 8 });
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
    const [second] = await sql<
      { id: string; email: string }[]
    >`INSERT INTO users(email,is_admin) VALUES ('second@example.test',false) RETURNING id,email`;

    const secondId = second!.id;
    const fetch = vi.fn(async () => {
      throw Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetch);
    const logs: string[] = [];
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
        teamDeps: () => ({
          hostSecrets: () => [],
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
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${secondId})`;
    scope.policy = await readFolderPolicy(sql as unknown as LivePostgresSql, writer);
    const live = sql as unknown as LivePostgresSql;
    const { executeMcpTool } = await import("../src/mcp/tool_executor.js");
    const refused = vi.fn();
    const atom = { issuer, sql: async () => live, config: async () => ({ atom_enabled: true, atom_server_url: url }) };
    const host = {
      cards: routes,
      folders: { ...routes, serviceProvider: async () => routes.provider },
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

    const question = "Where are the project files?";
    const call = (
      session: string | null = mainSession,
      question = "Where are the project files?",
      principal: "internal" | "external" = "internal",
    ) => executeMcpTool(host, "ask_team", { question }, { principal, callerSessionId: session, nodeId: "one" });
    const current = async (folder: string) => {
      const [row] = await sql<
        { id: string; questionId: string; request: string; status: string }[]
      >`SELECT c.id,q.id AS "questionId",c.request,c.status FROM cards c JOIN card_questions q ON c.id=q.card_id WHERE c.folder_id=${folder} AND q.answer IS NULL ORDER BY c.number DESC`;
      return row!;
    };
    const reply = async (folder: string, word: string, mode = "choice", person = writer, extra = {}) => {
      const q = await current(folder);
      return mutateCardRouteBody(
        routes,
        "answer_card_question",
        q.id,
        {
          questionId: q.questionId,
          mode,
          ...(mode === "choice" ? { option: word } : { answer: word }),
          idempotencyKey: randomUUID(),
        },
        () => ({ restricted: true, policy: scope.policy }),
        () => ({ ...actor, actorUserId: person === writer ? email : second!.email, ...extra }),
      );
    };
    expect((await call("team")).isError).toBe(true);
    expect((await call(null)).isError).toBe(true);
    expect((await call(mainSession, question, "external")).isError).toBe(true);
    await sql`UPDATE sessions SET execution_registration_id='r' WHERE session_id=${mainSession}`;
    await sql`INSERT INTO steering_active_turns VALUES (${mainSession},'r','turn',ARRAY['notice'],true)`;
    expect((await call()).isError).toBe(true);
    await sql`DELETE FROM steering_active_turns WHERE session_id=${mainSession}`;
    await sql`UPDATE sessions SET folder_id='knowledge' WHERE session_id=${mainSession}`;
    expect((await call()).isError).toBe(true);
    await sql`UPDATE sessions SET folder_id='home' WHERE session_id=${mainSession}`;
    await sql`INSERT INTO steering_launch_invokers VALUES('session',${mainSession},ARRAY[${secondId}::uuid],'{}')`;
    expect((await call()).isError).toBe(true);
    await sql`DELETE FROM steering_launch_invokers WHERE launch_id=${mainSession}`;
    expect(refused).toHaveBeenCalledWith(expect.objectContaining({ action: "team.refused" }));
    let signedIn = email;
    const routeOptions = {
      ...routes,
      nodeCredentials: null,
      environment: "test",
      accessProvider: { resolveAccess: () => scope },
      resolveDashboardUserId: () => signedIn,
    } as Parameters<typeof registerCardRoutes>[1];
    registerCardRoutes(app, routeOptions);
    registerFolderWorkspaceRoutes(app, routeOptions);
    const http = async (q: Awaited<ReturnType<typeof current>>, payload: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/api/cards/" + q.id + "/questions/" + q.questionId + "/answer",
        payload: { ...payload, idempotencyKey: randomUUID() },
      });

    const result = await call();
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const first = await current("home");
    expect(first.request).toBe(question);
    expect(await sql`SELECT delivery_id FROM session_deliveries`).toEqual([]);
    expect(await current("knowledge")).toBeUndefined();
    for (const extra of [
      { auditChannel: "mcp" },
      { oauthClient: { clientId: "a", clientName: "a" } },
      { actorUserId: "maker@example.test" },
      { actorUserId: second!.email },
    ]) {
      await expect(reply("home", "Ask the team", "choice", writer, extra)).rejects.toThrow();
    }
    await expect(reply("home", "Ask the team", "text")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await sql`SELECT channel,user_id,subject_user_id FROM audit_entries WHERE action='team.refused' AND item_id=${first.id}`,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: "mcp", user_id: writer, subject_user_id: writer }),
        expect.objectContaining({ channel: "web", user_id: secondId, subject_user_id: writer }),
      ]),
    );
    const approved = await http(first, { mode: "choice", option: "Ask the team" });
    expect(approved.statusCode, approved.body).toBe(200);
    const posted = await current("knowledge");
    expect(posted.request).toContain(question);
    scope.policy = await readFolderPolicy(live, secondId);
    signedIn = second!.email;
    const answered = await http(posted, { mode: "text", answer: "On the shared drive" });
    expect(answered.statusCode, answered.body).toBe(200);
    expect((await http(posted, { mode: "text", answer: "Duplicate" })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await sql`SELECT body FROM card_comments WHERE card_id=${first.id}`).toEqual([
      { body: "On the shared drive" },
    ]);
    expect(await sql`SELECT status FROM cards WHERE id=${first.id}`).toEqual([{ status: "review" }]);
    expect(await sql`SELECT reason FROM audit_entries WHERE action='team.check'`).toEqual([{ reason: "unavailable" }]);
    expect(fetch).not.toHaveBeenCalled();
    const root = randomUUID(),
      outside = randomUUID(),
      nested = randomUUID(),
      skill = randomUUID(),
      leaf = randomUUID(),
      linked = randomUUID();
    const id = randomUUID(),
      ref = "{{secret:atom-key-" + id + "}}";
    const record = { id, agent_id: "own", is_active: true, access_scope: "branches", api_managed: true, name: null };
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('editor','Private','home',${secondId})`;
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) SELECT 'librarian','Librarian',id FROM users WHERE is_admin LIMIT 1`;
    await sql`INSERT INTO sessions(session_id,agent_id,node_id,pas_kind,status,folder_id,metadata) VALUES ('pas','librarian','one','team','completed','private','[{"type":"persistent_session","value":{"enabled":true}}]')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('librarian','{"session_id":"pas"}','admin')`;
    const { createMcpCentralService } = await import("../src/mcp_central/service.js");
    const central = createMcpCentralService({ resolveSql: atom.sql });
    await central.addManagedNode("one");
    await central.putServer("own", {
      type: "streamable_http",
      node_scope: ["one"],
      config: { url: url + "/mcp", headers: { "X-Api-Key": ref }, allow_in_sandbox: true },
    });
    await central.putProfile("profile", { mcp_servers: ["own"] });
    await central.setAgentBindings("librarian", { node_ids: ["one"], mcp_profile_id: "profile" });
    await sql`INSERT INTO atom_profile_keys(profile_id,atom_key_id,mcp_server_id,enabled,follow_kind) VALUES ('profile',${id},'own',true,'nobody')`;
    await sql`INSERT INTO mcp_secrets(name,value) VALUES (${"atom-key-" + id},'own-value')`;
    await sql`UPDATE mcp_managed_nodes SET central_active=true,applied_mode='central',applied_revision=(SELECT current_revision FROM mcp_config_state WHERE id=1)`;
    await sql`INSERT INTO atom_branch_mappings(atom_node_id,atom_node_title,folder_id) VALUES (${root},'Root','knowledge'),(${nested},'Elsewhere','private')`;
    await sql`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${skill},${secondId})`;
    const match = randomUUID();
    let scenario = "limited";
    const { searchAtom } = await import("../src/search/team_atom.js");
    const ordinary = await searchAtom(
      host.teamSearch!,
      question,
      async () => ({ reason: "shared_run" }),
      new AbortController().signal,
    );
    expect(JSON.stringify(ordinary)).not.toContain("limited");
    expect(fetch).not.toHaveBeenCalled();
    const searches: unknown[] = [];
    const access: string[] = [];
    const person = { id: randomUUID(), identities: [{ issuer, subject: secondId }] };
    const branch = (id: string, parent_node_id: string | null) => ({
      id,
      parent_node_id,
      title: "Sensitive title",
      has_children: id === root,
    });
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      const path = new URL(input);
      switch (path.pathname.split("/").pop()) {
        case "keys":
          return Response.json([record]);
        case "grants":
          return Response.json([]);
        case "nodes":
          return Response.json(
            path.searchParams.has("parent")
              ? [leaf, linked, nested, skill].map((node) => branch(node, root))
              : [branch(root, null), branch(outside, null)],
          );
        case "card-access": {
          const requested = JSON.parse(String(init.body)).card_ids[0];
          access.push(requested);
          if (requested !== match) throw Error("Later access check failed");
          return Response.json({ cards: [{ card_id: requested, found: true }], readers: [person], writers: [person] });
        }
        case "mcp": {
          searches.push({ key: new Headers(init.headers).get("x-api-key"), ...JSON.parse(String(init.body)).params });
          if (scenario === "error") throw Error("own-value");
          if (scenario === "timeout") throw new DOMException("deadline", "TimeoutError");
          const hits = [outside, nested, skill, linked, ...(scenario === "limited" ? [leaf] : [])].map((node_id) => ({
            node_id,
            is_symlink: node_id === linked,
            card_id: node_id === leaf ? match : randomUUID(),
            title: "Sensitive title",
            score: 714,
          }));
          if (scenario === "limited") hits.push({ ...hits.at(-1)!, card_id: randomUUID() });
          return Response.json({ result: { content: [{ text: JSON.stringify(hits) }] } });
        }
      }
      throw Error("Unexpected Atom request");
    });
    const press = async () => {
      scope.policy = await readFolderPolicy(live, writer);
      const res = await call();
      expect(res.isError, JSON.stringify(res)).not.toBe(true);
      const home = await current("home");
      if (!searches.length) {
        const post = vi.spyOn(service, "createTeam").mockRejectedValueOnce(Error("transient"));
        await expect(reply("home", "Ask the team")).rejects.toThrow(/Press again/);
        post.mockRestore();
        expect(searches).toHaveLength(1);
      }
      await reply("home", "Ask the team");
      const audit = await sql`SELECT reason FROM audit_entries WHERE action='team.check' AND item_id=${home.id}`;
      const notes = await sql`SELECT body FROM card_comments WHERE card_id=${home.id}`;
      expect(JSON.stringify([home, res, audit, notes, logs])).not.toMatch(
        /Sensitive title|own-value|score|second@example/,
      );
      return { home, audit, notes };
    };
    for (const option of ["Can't share", "Ask everyone"]) {
      signedIn = email;
      const { home, audit, notes } = await press();
      const history = await app.inject({ method: "GET", url: "/api/folders/home/operations" });
      expect(history.statusCode, history.body).toBe(200);
      const mcp = await executeMcpTool(
        host,
        "list_folder_operations",
        { folder_id: "home" },
        { principal: "internal", callerSessionId: mainSession, nodeId: "one" },
      );
      expect(mcp.isError, JSON.stringify(mcp)).not.toBe(true);
      for (const items of [history.json().items, mcp, await service.listOperations("home")]) {
        const serialized = JSON.stringify(items);
        expect(serialized).toContain(home.id);
        expect(serialized).not.toMatch(/team_check|team-check:|"editor"|"limited"|"unavailable"|"not_found"|"found"/);
      }
      expect(await sql`SELECT item_title FROM audit_entries WHERE action='team.check' AND item_id=${home.id}`).toEqual([
        { item_title: null },
      ]);
      expect(audit, JSON.stringify({ searches, access })).toEqual([{ reason: "limited" }]);
      expect(notes).toEqual([{ body: "There may be an answer in a limited area." }]);
      expect(await current("knowledge")).toBeUndefined();
      scope.policy = await readFolderPolicy(live, secondId);
      expect((await current("editor")).request).toContain(question);
      if (option === "Ask everyone") {
        for (const [status, archived] of [["done", false], ["cancelled", false], [home.status, true]] as const) {
          await sql`UPDATE cards SET status=${status}, archived=${archived} WHERE id=${home.id}`;
          await expect(reply("editor", option, "choice", secondId)).rejects.toThrow(/closed or unavailable/);
          expect(await current("knowledge")).toBeUndefined();
        }
        await sql`UPDATE cards SET status=${home.status}, archived=false WHERE id=${home.id}`;
      }
      await reply("editor", option, "choice", secondId);
      if (option === "Ask everyone") await reply("knowledge", "Shared answer", "text", secondId);
      expect(await sql`SELECT body FROM card_comments WHERE card_id=${home.id} AND body NOT LIKE 'There may%'`).toEqual(
        [{ body: option === "Ask everyone" ? "Shared answer" : "Nobody could answer." }],
      );
      await sql`UPDATE cards SET status='done' WHERE id=${home.id}`;
    }
    for (scenario of ["outside", "error", "timeout"]) {
      const { home, audit, notes } = await press();
      expect(audit).toEqual([{ reason: scenario === "outside" ? "not_found" : "unavailable" }]);
      expect(notes).toEqual([]);
      expect((await current("knowledge")).request).toContain(question);
      await sql`UPDATE cards SET status='done' WHERE id=${home.id}`;
    }
    scope.policy = await readFolderPolicy(live, secondId);
    await expect(reply("knowledge", "Late reply", "text", secondId)).rejects.toThrow(/closed or unavailable/);
    expect(await sql`SELECT 1 FROM card_comments WHERE body='Late reply'`).toEqual([]);
    expect(access).toEqual([match, match]);
    expect(searches).toHaveLength(5);
    for (const search of searches)
      expect(search).toEqual({
        key: "own-value",
        name: "search_cards",
        arguments: { root_node_id: root, query: "Where are the project files", limit: 10, strategy: "strict" },
      });
    await sql`UPDATE cards SET status='done' WHERE id=${first.id}`;
    await sql`UPDATE atom_profile_keys SET enabled=false`;
    expect((await press()).audit).toEqual([{ reason: "unavailable" }]);
    await sql`UPDATE atom_profile_keys SET enabled=true`;
    expect((await call(mainSession, "one")).isError).not.toBe(true);
    await reply("home", "Ask the team");
    expect(searches).toHaveLength(5);
    expect((await current("knowledge")).request).toContain("one");
    const edited = await current("knowledge");
    await sql`UPDATE card_questions SET revision=2,revised_at=now(),text='Changed' WHERE id=${edited.questionId}`;
    scope.policy = await readFolderPolicy(live, secondId);
    await expect(reply("knowledge", "Must not send", "text", secondId)).rejects.toThrow();
    expect(await sql`SELECT 1 FROM card_comments WHERE body='Must not send'`).toEqual([]);
    scope.policy = await readFolderPolicy(live, writer);
    expect((await call()).isError).not.toBe(true);
    const revised = await current("home");
    await sql`UPDATE card_questions SET revision=2,revised_at=now(),text='Changed' WHERE id=${revised.questionId}`;
    await reply("home", "Ask the team");
    expect(searches).toHaveLength(5);
    await sql`UPDATE cards SET status='done' WHERE folder_id='home'`;
    const results = await Promise.all(Array.from({ length: 6 }, () => call()));
    expect(results.filter((r) => !r.isError)).toHaveLength(5);
    const questions = await sql<
      { id: string; q: string }[]
    >`SELECT c.id,q.id AS q FROM cards c JOIN card_questions q ON c.id=q.card_id WHERE c.folder_id='home' AND q.answer IS NULL`;
    expect(questions).toHaveLength(5);
    const approve = ({ id, q }: (typeof questions)[number]) =>
      mutateCardRouteBody(
        routes,
        "answer_card_question",
        id,
        { questionId: q, mode: "choice", option: "Ask the team", idempotencyKey: randomUUID() },
        () => scope,
        () => actor,
      );
    scenario = "limited";
    const placement = vi
      .spyOn(await import("../src/librarian/questions.js"), "placement")
      .mockRejectedValue(Error("placement unavailable"));
    const presses = await Promise.allSettled([questions[0]!, questions[0]!, questions[1]!, questions[2]!].map(approve));
    expect(placement).toHaveBeenCalledTimes(2);
    placement.mockRestore();
    expect(
      await sql`SELECT reason FROM audit_entries WHERE action='team.check'
      AND item_id=ANY(${questions.map((q) => q.id)}::text[])`,
    ).toEqual([{ reason: "unavailable" }, { reason: "unavailable" }]);
    expect(await sql`SELECT 1 FROM card_comments WHERE card_id=ANY(${questions.map((q) => q.id)}::text[])`).toEqual([]);
    expect(
      await sql`SELECT 1 FROM cards WHERE folder_id='knowledge'
      AND external_refs->0->>'id'=ANY(${questions.map((q) => q.id)}::text[])`,
    ).toHaveLength(2);
    expect(presses.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await sql`SELECT item_id FROM audit_entries WHERE action='team.check'`).toHaveLength(10);
    expect(searches).toHaveLength(7);
    expect(await sql`SELECT 1 FROM cards WHERE folder_id='knowledge' GROUP BY external_refs HAVING count(*)>1`).toEqual(
      [],
    );
    expect(JSON.stringify(refused.mock.calls)).not.toContain(question);
  } finally {
    await app.close();
    vi.unstubAllGlobals();
    await db.cleanup();
  }
}, 30000);
