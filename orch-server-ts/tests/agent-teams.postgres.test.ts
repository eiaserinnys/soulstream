import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, it, expect } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx, recordWorkReceipt } from "./card-work-postgres-fixture.js";
import { registerAgentTeams } from "../src/agent-teams/routes.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import { createProfileUseAccess } from "../src/session/profile_use_access.js";
import { resolverFor } from "./sql_test_helpers.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardExecutionService } from "../src/cards/card_execution_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";

const app = Fastify(),
  base = "/api/agent-teams",
  roleCardNodeId = randomUUID();
let h: PagePostgresHarness;
const executionAttempts: string[] = [];
const users = new Map<string, { id: string; email: string; isAdmin: boolean }>();
const roles = new Map<string, string>();
const run = { folderId: "work", title: "Task", request: "private request", idempotencyKey: "once" };
const call = (who: string, method: "GET" | "POST" | "PUT" | "DELETE", path = "", payload?: object) =>
  app.inject({
    method,
    url: base + path,
    headers: { who, ...(who === "session" ? { "x-soulstream-agent-session-id": "admin-agent" } : {}) },
    payload,
  });
const place = (agentId: string, isLead = false) => ({ agentId, isLead, modelPreset: "chosen", roleCardNodeId });
async function make(members: object[], who = "owner") {
  const r = await call(who, "POST", "", { name: "Crew", members });
  expect(r.statusCode, r.body).toBe(200);
  const team = r.json();
  for (const [level, role] of roles) {
    await h.sql`INSERT INTO role_entries(role_id,resource_kind,agent_team_id,level)
      VALUES(${role},'agent_team',${team.id},${level})`;
  }
  return team;
}
async function remove(agent: string) {
  const r = await app.inject({
    method: "DELETE",
    url: "/api/agent-profiles/" + agent,
    payload: { expected_version: 1 },
  });
  expect(r.statusCode, r.body).toBe(204);
}
beforeAll(async () => {
  h = await createPagePostgresHarness({ currentSchema: true });
  const { sql, liveSql } = h;
  for (const who of ["admin", "owner", "view", "use", "edit", "manage", "stranger"]) {
    const email = who + "@team.test",
      isAdmin = who === "admin";
    const [row] = await sql`INSERT INTO users(email,is_admin) VALUES(${email},${isAdmin}) RETURNING id`;
    users.set(who, { id: row!.id, email, isAdmin });
    if (["view", "use", "edit", "manage"].includes(who)) {
      const [role] = await sql`INSERT INTO roles(name) VALUES(${"team-" + who}) RETURNING id`;
      roles.set(who, role!.id);
      if (who === "edit") {
        const [group] = await sql`INSERT INTO groups(name) VALUES('Editors') RETURNING id`;
        await sql`INSERT INTO group_members(group_id,user_id) VALUES(${group!.id},${row!.id})`;
        await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${role!.id},'group',${group!.id})`;
      } else
        await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${role!.id},'user',${row!.id})`;
    }
  }
  await sql`INSERT INTO folders(id,name,created_by_user_id) VALUES('work','Work',${users.get("admin")!.id})`;
  for (const id of ["a", "b", "c", "private", "orphan", "gone", "extra", "lead0", "lead1", "lead2", "lead3"]) {
    await sql`INSERT INTO agent_profiles(agent_id,name,default_preset,owner_user_id)
      VALUES(${id},${id},'default',${id === "orphan" ? null : users.get("admin")!.id})`;
  }
  for (const who of ["owner", "edit", "use", "manage"]) {
    const [role] = await sql`INSERT INTO roles(name) VALUES(${"profiles-" + who}) RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${role!.id},'user',${users.get(who)!.id})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,agent_profile_id,level)
      SELECT ${role!.id},'agent_profile',agent_id,'use' FROM agent_profiles WHERE agent_id<>'private'`;
  }
  const resolver = resolverFor(liveSql),
    portraits = createFakeAgentPortraits();
  registerAgentProfileRoutes(app, {
    repository: createLiveAgentProfileRepository(resolver, portraits),
    portraits,
    bundleRepository: { list: async () => [] } as never,
  });
  const db = createFolderContentSqlAdapter(liveSql);
  const cards = new CardControlPlaneService(db, { appendEventTx: appendCardEventTx });
  const executor = new CardExecutionService({
    sql: db,
    cards,
    validate: async (card) => {
      executionAttempts.push(card.id);
      if (card.title === "Failure") throw Object.assign(new Error("Node disconnected"), { statusCode: 409 });
      if (card.title === "Denied") throw Object.assign(new Error("Profile denied"), { statusCode: 403 });
      if (card.title === "Internal") throw new Error("private database failure");
      return { nodeId: card.node_id!, agentId: card.assignee_agent_id!, modelPreset: card.model_preset! };
    },
    launch: async (input) => {
      const { sessionId, cardId } = input;
      expect(input.actor).toMatchObject({ actorKind: "user", actorUserId: users.get("use")!.email });
      await sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset)
        SELECT ${sessionId},node_id,assignee_agent_id,'initializing',id,model_preset FROM cards WHERE id=${cardId}`;
      await recordWorkReceipt(h, sessionId, "running", {
        registrationId: "reg-" + cardId,
        executionCommandId: "cmd-" + cardId,
      });
    },
    ensure: async () => ({ state: "started", execution: { registrationId: "reg", executionCommandId: "cmd" } }),
  });
  registerAgentTeams(app, {
    sql: liveSql,
    person: async (req) => users.get(req.headers.who === "session" ? "admin" : String(req.headers.who)) ?? null,
    profileUse: createProfileUseAccess(resolver, () => {}),
    defaultNode: () => "node",
    folderEdit: async (req, id) => req.headers.who !== "view" && id === "work",
    allowedFolderIds: async () => ["work"],
    presets: async (email, node) => [
      { id: "chosen", reason: "limit_rejected" },
      { id: "default", reason: null },
      { id: "restricted", reason: email.startsWith("admin") ? null : "no_account_permission" },
      ...(node === "node" ? [{ id: "other", reason: null }] : []),
    ],
    cards: async () => cards,
    executor: async () => executor,
  });
}, 60000);
afterAll(async () => {
  await app.close();
  await h?.cleanup();
});

it("starts empty and enforces personal, shared, group and human access", async () => {
  expect((await call("admin", "GET")).json()).toEqual({ teams: [] });
  const team = await make([]),
    path = "/" + team.id;
  for (const [who, level] of Object.entries({
    admin: "manage",
    owner: "manage",
    view: "view",
    use: "use",
    edit: "edit",
    manage: "manage",
  })) {
    expect((await call(who, "GET", path)).json().level).toBe(level);
    expect((await call(who, "GET", path)).json().isOwn).toBe(who === "owner");
    expect((await call(who, "GET")).json().teams).toContainEqual(expect.objectContaining({ id: team.id, level }));
  }
  for (const [method, suffix] of [
    ["GET", ""],
    ["PUT", ""],
    ["DELETE", ""],
    ["POST", "/check"],
    ["POST", "/start"],
  ] as const) {
    const hidden = await call("stranger", method, path + suffix);
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).toBe((await call("stranger", method, "/" + randomUUID() + suffix)).body);
    expect((await call("session", method, path + suffix)).statusCode).toBe(403);
  }
  expect((await call("view", "PUT", path, team)).statusCode).toBe(403);
  expect((await call("unknown", "GET")).statusCode).toBe(401);
  expect((await call("session", "POST", "", team)).statusCode).toBe(403);
  expect((await call("stranger", "GET")).json().teams).toEqual([]);
  expect((await call("owner", "POST", "", { ...team, shared: true })).statusCode).toBe(403);
  expect((await call("admin", "POST", "", { ...team, shared: true })).json().ownerUserId).toBeNull();
  for (const who of ["view", "use", "edit"]) expect((await call(who, "DELETE", path)).statusCode).toBe(403);
  expect((await call("manage", "DELETE", path)).statusCode).toBe(204);
  expect(await h.sql`SELECT FROM role_entries WHERE agent_team_id=${team.id}`).toHaveLength(0);
});
it("replaces places once, keeps ownership and profiles, rejects stale and unauthorized edits", async () => {
  const profiles = () => h.sql`SELECT * FROM agent_profiles ORDER BY agent_id`,
    before = await profiles();
  const team = await make([place("a", true), place("b")]),
    path = "/" + team.id;
  const save = (members: object[]) => call("edit", "PUT", path, { ...team, shared: true, members });
  for (const [members, status] of [
    [[place("a", true), place("b", true)], 400],
    [[place("a"), place("a")], 400],
    [[place("private")], 403],
    [[{ ...place("c"), modelPreset: "restricted" }], 403],
    [[{ agentId: null }], 400],
    [Array(31).fill(place("a")), 400],
  ] as const)
    expect((await save([...members])).statusCode).toBe(status);
  expect((await call("owner", "GET", path)).json()).toEqual(team);
  const members = [
    { ...team.members[1], isLead: true, roleCardNodeId: null, modelPreset: null },
    { ...team.members[0], isLead: false },
  ];
  expect((await Promise.all([save(members), save(members)])).map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await call("owner", "GET", path)).json()).toMatchObject({ members, ownerUserId: team.ownerUserId });
  expect(await profiles()).toEqual(before);
});
it.each(["new agent", "existing agent", "promote another", "remove and promote"])(
  "repairs an empty lead in one save: %s",
  async (mode) => {
    const id = "lead" + ["new agent", "existing agent", "promote another", "remove and promote"].indexOf(mode);
    const team = await make([place(id, true), { agentId: "b" }]),
      path = "/" + team.id;
    await remove(id);
    expect((await call("edit", "PUT", path, team)).statusCode).toBe(409);
    const current = (await call("edit", "GET", path)).json(),
      [empty, other] = current.members;
    expect(empty).toEqual({ ...team.members[0], agentId: null, agentName: null });
    expect((await call("use", "POST", path + "/start", run)).json().problems).toEqual([
      { code: "lead_empty", placeId: empty.id },
    ]);
    const promoted = { ...other, isLead: true };
    const members =
      mode === "new agent"
        ? [{ ...empty, agentId: "a", agentName: "a" }, other]
        : mode === "existing agent"
          ? [{ ...empty, agentId: "b", agentName: "b" }]
          : mode === "promote another"
            ? [{ ...empty, isLead: false }, promoted]
            : [promoted];
    const body = { ...current, members };
    expect((await call("use", "PUT", path, body)).statusCode).toBe(403);
    const saved = await call("edit", "PUT", path, body);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().members).toEqual(members);
    if (mode === "promote another") return;
    const started = await call("use", "POST", path + "/start", run);
    expect(started.statusCode, started.body).toBe(200);
    expect(started.json().card.status).toBe("running");
    expect((await call("use", "POST", path + "/start", run)).json().card.id).toBe(started.json().card.id);
    const rows = await h.sql`SELECT * FROM cards WHERE brief LIKE ${"%" + team.id + "%"}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      created_by_user_id: users.get("use")!.id,
      model_preset: mode === "remove and promote" ? "default" : "chosen",
    });
    expect(rows[0]!.brief).toContain("Crew");
    expect(JSON.parse(rows[0]!.brief.split("\n")[1])).toEqual(
      members.map(({ agentId, isLead, roleCardNodeId, modelPreset }) => ({
        agentId,
        isLead,
        roleCardNodeId,
        modelPreset: modelPreset ?? "default",
      })),
    );
    expect(rows[0]!.brief).toContain("exactly");
    expect(rows[0]!.brief).toContain('"isLead":true');
    if (mode === "new agent") expect(rows[0]!.brief).toContain(roleCardNodeId);
    expect(await h.sql`SELECT FROM audit_entries WHERE item_id=${team.id} AND request_id=${rows[0]!.id}`).toHaveLength(
      1,
    );
  },
);
it("reports every applicable problem for the same team with and without a lead mark", async () => {
  const team = await make(
    [
      place("gone", true),
      place("extra"),
      { ...place("private"), modelPreset: "restricted" },
      { ...place("orphan"), modelPreset: "other" },
    ],
    "admin",
  );
  const path = "/" + team.id;
  await remove("gone");
  await remove("extra");
  const current = (await call("edit", "GET", path)).json();
  const [a, b, c, d] = current.members;
  expect(a.agentName).toBeNull();
  expect(c.agentName).toBe("private");
  for (const marked of [true, false]) {
    if (!marked) {
      a.isLead = false;
      expect((await call("edit", "PUT", path, current)).statusCode).toBe(200);
    }
    const problems = [
      { code: "team_use" },
      { code: "folder_edit" },
      ...(marked ? [] : [{ code: "lead_missing" }]),
      { code: marked ? "lead_empty" : "place_empty", placeId: a.id },
      { code: "place_empty", placeId: b.id },
      { code: "agent_use", placeId: c.id, agentId: "private" },
      { code: "preset_use", placeId: c.id, modelPreset: "restricted" },
      { code: "agent_use", placeId: d.id, agentId: "orphan" },
      { code: "agent_owner_left", placeId: d.id, agentId: "orphan" },
      { code: "preset_missing", placeId: d.id, modelPreset: "other" },
    ];
    for (const op of ["check", "start"]) {
      const r = await call("view", "POST", path + "/" + op, { ...run, nodeId: "elsewhere" });
      expect(r.statusCode, r.body).toBe(op === "check" ? 200 : 409);
      expect(r.json()).toEqual({ problems });
    }
    expect(await h.sql`SELECT FROM cards WHERE brief LIKE ${"%" + team.id + "%"}`).toHaveLength(0);
    expect(
      await h.sql`SELECT FROM audit_entries WHERE item_id=${team.id} AND action='agent_team.start_refused'`,
    ).toHaveLength(marked ? 1 : 2);
  }
  expect((await call("use", "POST", path + "/start", run)).json().problems).toContainEqual({
    code: "agent_use",
    placeId: c.id,
    agentId: "private",
  });
});

it("keeps the card and returns the reason if execution fails", async () => {
  const team = await make([place("a", true)]);
  const response = await call("use", "POST", "/" + team.id + "/start", { ...run, title: "Failure" });
  expect(response.statusCode).toBe(409);
  const { card, reason } = response.json();
  expect(reason).toBe("Node disconnected");
  expect(await h.sql`SELECT title FROM cards WHERE id=${card.id}`).toEqual([{ title: "Failure" }]);
});

it("returns the same card to simultaneous starts with one key", async () => {
  const team = await make([place("a", true)]);
  const responses = await Promise.all(Array.from({ length: 3 }, () => call("use", "POST", "/" + team.id + "/start", run)));
  for (const response of responses) expect([200, 202], response.body).toContain(response.statusCode);
  const ids = responses.map(response => response.json().card.id);
  expect(new Set(ids).size).toBe(1);
  expect(await h.sql`SELECT id FROM cards WHERE brief LIKE ${"%" + team.id + "%"}`).toEqual([{ id: ids[0] }]);
  expect(await h.sql`SELECT FROM audit_entries WHERE item_id=${team.id} AND action='agent_team.start'`).toHaveLength(1);
});

it("uses place, node and profile defaults in order and only requires a preset for the lead", async () => {
  const team = await make([place("a", true), place("b"), place("c")].map((m) =>
    m.agentId === "c" ? m : { ...m, modelPreset: null }));
  const path = "/" + team.id;
  await h.sql`UPDATE agent_profiles SET default_preset=null WHERE agent_id='b'`;
  await h.sql`INSERT INTO agent_profile_node_bindings(agent_id,node_id,workspace_dir,overrides)
    VALUES ('a','node','work','{"default_preset":"other"}'),('c','node','work','{"default_preset":"restricted"}')`;
  const started = await call("use", "POST", path + "/start", run);
  expect(started.statusCode, started.body).toBe(200);
  const [saved] = await h.sql`SELECT model_preset,brief FROM cards WHERE id=${started.json().card.id}`;
  expect(saved!.model_preset).toBe("other");
  expect(JSON.parse(saved!.brief.split("\n")[1]).map((m: { modelPreset: string | null }) => m.modelPreset))
    .toEqual(["other", null, "chosen"]);
  await h.sql`UPDATE agent_profiles SET default_preset=null WHERE agent_id='a'`;
  const check = await call("use", "POST", path + "/check", { folderId: "work", nodeId: "elsewhere" });
  expect(check.json().problems).toEqual([{ code: "lead_preset_required", placeId: team.members[0].id }]);
});

it("refuses a moved card on replay and filters inaccessible links on success and refusal", async () => {
  const team = await make([place("c", true)]);
  const path = "/" + team.id + "/start";
  const denied = { ...run, title: "Denied", idempotencyKey: "denied" };
  const moved = (await call("use", "POST", path, denied)).json().card.id;
  await h.sql`INSERT INTO folders(id,name,created_by_user_id) VALUES('hidden','Hidden',${users.get("admin")!.id})`;
  await h.sql`UPDATE cards SET folder_id='hidden' WHERE id=${moved}`;
  const retry = await call("use", "POST", path, denied);
  expect(retry.statusCode).toBe(403);
  expect(retry.json()).not.toHaveProperty("card");
  expect(executionAttempts.filter(id => id === moved)).toHaveLength(1);
  for (const [title, status] of [["Success", 200], ["Failure", 409]] as const) {
    const payload = { ...run, title, idempotencyKey: title };
    const id = (await call("use", "POST", path, payload)).json().card.id;
    await h.sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status) VALUES(${randomUUID()},${id},${moved},'done')`;
    const replay = await call("use", "POST", path, payload);
    expect(replay.statusCode).toBe(status);
    expect(replay.json().card.links.outgoing).toEqual([]);
  }
});

it("preserves execution refusal status and sends internal errors to server error handling", async () => {
  const team = await make([place("c", true)]);
  const start = (title: string) => call("use", "POST", "/" + team.id + "/start", { ...run, title, idempotencyKey: title });
  const denied = await start("Denied");
  expect(denied.statusCode).toBe(403);
  expect(denied.json()).toMatchObject({ card: { title: "Denied" }, reason: "Profile denied" });
  const internal = await start("Internal");
  expect(internal.statusCode).toBe(500);
  expect(internal.body).not.toContain("private database failure");
});
