import { createBackendPermissionResolver, type BackendTarget } from "../src/session/backend_permission.js";
import { intersectAccountScopes } from "@soulstream/wire-schema/account-scope";
import type { NodeConnectionSnapshot } from "../src/node/registry.js";

import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerAccessExplainRoutes } from "../src/admin/access_explain_routes.js";
import type { AdminUsersRouteProvider } from "../src/admin/admin_users_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { levels, readFolderPolicy } from "../src/board/folder_policy.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const app = Fastify();
let db: IsolatedPostgres;
let member: string;
let admin: string;
let denyRole: string;
const folders = ["access-parent", "access-child", "access-other"] as const;
const explain = "/api/admin/access/explain";
const reach = "/api/admin/access/reach";

beforeAll(async () => {
  db = await openIsolatedPostgres();
  const { sql } = db;
  const [person] = await sql`INSERT INTO users(email) VALUES ('access-person@example.test') RETURNING id`;
  const [owner] = await sql`INSERT INTO users(email,is_admin) VALUES ('access-admin@example.test',TRUE) RETURNING id`;
  member = person!.id;
  admin = owner!.id;
  await sql`INSERT INTO folders(id,name,parent_folder_id) VALUES
    (${folders[0]},'Parent',NULL),(${folders[1]},'Child',${folders[0]}),(${folders[2]},'Other',NULL)`;
  await sql`UPDATE folders SET archived = TRUE WHERE id IN (${folders[0]}, ${folders[2]})`;
  await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES ('access-doc',${folders[1]},'Document')`;
  const [deny] = await sql`INSERT INTO roles(name) VALUES ('Stop at Parent') RETURNING id`;
  const [allow] = await sql`INSERT INTO roles(name) VALUES ('All folders') RETURNING id`;
  denyRole = deny!.id;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (${denyRole},'user',${member}),(${allow!.id},'user',${member})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect,level) VALUES
    (${denyRole},'folder',${folders[0]},'deny',NULL),
    (${denyRole},'folder',${folders[1]},'allow','edit'),
    (${allow!.id},'folder_root',NULL,'allow','edit')`;
  const provider: Pick<AdminUsersRouteProvider, "roleSql" | "currentEmail" | "isAdminEmail"> = {
    roleSql: async () => sql as unknown as LivePostgresSql,
    currentEmail: request => request.headers["x-member"] ? "access-person@example.test" : "access-admin@example.test",
    isAdminEmail: email => email === "access-admin@example.test",
  };
  registerAccessExplainRoutes(app, provider);
}, 60_000);

afterAll(async () => {
  await app.close();
  await db?.cleanup();
}, 60_000);

it("explains the ancestor deny and agrees with enforcement on every folder", async () => {
  const policy = await readFolderPolicy(db.sql, member);
  for (const folderId of folders) {
    const response = await app.inject({ url: explain, query: { userId: member, folderId } });
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.level).toBe([...levels].reverse().find(level => level !== "none" && policy.allows(folderId, level)) ?? "none");
    expect(result.roles).toHaveLength(2);
    if (folderId !== folders[2]) {
      expect(result.decidingEntry).toMatchObject({ role_id: denyRole, resource_id: folders[0], effect: "deny" });
      expect(result.entryFolders).toContainEqual({ id: folders[0], name: "Parent" });
    }
    if (folderId === folders[1]) {
      expect(result.roles).toContainEqual(expect.objectContaining({
        id: denyRole,
        nearestEntry: expect.objectContaining({ resource_id: folders[1], effect: "allow" }),
      }));
      expect(result.entryFolders).toContainEqual({ id: folders[1], name: "Child" });
    }
  }
  const item = await app.inject({ url: explain, query: { userId: member, itemId: "access-doc" } });
  expect(item.json()).toMatchObject({ folderId: folders[1], level: "none" });
  const bypass = await app.inject({ url: explain, query: { userId: admin, folderId: folders[1] } });
  expect(bypass.json()).toMatchObject({ adminSkipsEvaluation: true, decidingEntry: null, level: "manage" });
  const audit = await db.sql`SELECT subject_user_id,item_id FROM audit_entries
    WHERE entry_type='read' AND action='access.explain' AND user_id=${admin}`;
  expect(audit).toHaveLength(folders.length + 2);
});

it("matches both reach lists to enforcement and refuses non-Admins", async () => {
  const policy = await readFolderPolicy(db.sql, member);
  const byUser = await app.inject({ url: reach, query: { userId: member } });
  expect(byUser.statusCode).toBe(200);
  expect(byUser.json().folders).toContainEqual({ id: folders[2], name: "Other", level: "edit" });
  expect(byUser.json().folders.map((row: { id: string; level: string }) => [row.id, row.level]))
    .toEqual(folders.filter(id => policy.allows(id, "view")).map(id => [id, "edit"]));
  for (const folderId of folders) {
    const byFolder = await app.inject({ url: reach, query: { folderId } });
    expect(byFolder.statusCode).toBe(200);
    expect(byFolder.json().users).toContainEqual({ id: admin, level: "manage" });
    expect(byFolder.json().users.find((row: { id: string }) => row.id === member))
      .toEqual(policy.allows(folderId, "view") ? { id: member, level: "edit" } : undefined);
  }
  for (const url of [reach, explain]) {
    const response = await app.inject({ url, headers: { "x-member": "1" }, query: { userId: member } });
    expect(response.statusCode).toBe(403);
  }
  const audit = await db.sql`SELECT item_id FROM audit_entries WHERE entry_type='read' AND action='access.reach'`;
  expect(audit).toHaveLength(folders.length + 1);
});

it("explains owner and starter limits using the enforced decisions", async () => {
  const { sql } = db;
  const [owner] = await sql`INSERT INTO users(email) VALUES ('limited-owner@example.test') RETURNING id`;
  const [starter] = await sql`INSERT INTO users(email) VALUES ('starter@example.test') RETURNING id`;
  const [view] = await sql`INSERT INTO roles(name) VALUES ('Owner view') RETURNING id`;
  const [use] = await sql`INSERT INTO roles(name) VALUES ('Starter use') RETURNING id`;
  const [manage] = await sql`INSERT INTO roles(name) VALUES ('Profile manage') RETURNING id`;
  const [profile] = await sql`
    INSERT INTO agent_profiles(agent_id,name,owner_user_id)
    VALUES ('limited-agent','Limited agent',${owner!.id}) RETURNING principal_id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (${view!.id},'user',${owner!.id}),(${use!.id},'user',${starter!.id}),
    (${manage!.id},'agent_profile',${profile!.principal_id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,level) VALUES
    (${view!.id},'folder_root','view'),(${use!.id},'folder_root','use'),(${manage!.id},'folder_root','manage')`;
  await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,status,display_name)
    VALUES ('limited-session','limited-agent',${starter!.id},'running','Limited session')`;
  const profileQuery = {agentProfileId: "limited-agent"};
  const sessionQuery = {sessionId: "limited-session"};
  const agent = await app.inject({url: explain, query: {...profileQuery, folderId: folders[2]}});
  expect(agent.json()).toMatchObject({level: "view", decidingTerm: "owner", terms: [
    {kind: "owner", level: "view"}, {kind: "profile", level: "manage", decidingEntry: {role_id: manage!.id}},
  ], entryRoles: expect.arrayContaining([{id: manage!.id, name: "Profile manage"}])});
  const byFolder = await app.inject({url: reach, query: {folderId: folders[2]}});
  expect(byFolder.json().agentProfiles).toContainEqual({id: "limited-agent", name: "Limited agent", level: "view"});
  const subjects = await app.inject({url: "/api/admin/access/subjects"});
  expect(subjects.json()).toMatchObject({
    agentProfiles: [{id: "limited-agent", name: "Limited agent"}],
    sessions: [{id: "limited-session", name: "Limited session"}],
  });
  const denied = await app.inject({url: explain, headers: {"x-member": "1"}, query: {...sessionQuery, folderId: folders[2]}});
  expect(denied.statusCode).toBe(403);
  const [delegate] = await sql`
    INSERT INTO agent_profiles(agent_id,name,owner_user_id)
    VALUES ('delegate-agent','Delegate agent',${admin}) RETURNING principal_id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    VALUES (${manage!.id},'agent_profile',${delegate!.principal_id})`;
  await sql`INSERT INTO sessions(session_id,agent_id,caller_session_id,status)
    VALUES ('delegate-session','delegate-agent','limited-session','running')`;
  const delegated = await app.inject({url: explain, query: {sessionId: "delegate-session", folderId: folders[2]}});
  expect(delegated.statusCode).toBe(200);
  expect(delegated.json()).toMatchObject({
    level: "view", decidingTerm: "owner", decidingSessionId: "limited-session",
    terms: [
      {kind: "owner", level: "manage", sessionId: "delegate-session"},
      {kind: "profile", level: "manage", sessionId: "delegate-session"},
      {kind: "owner", level: "view", sessionId: "limited-session"},
      {kind: "profile", level: "manage", sessionId: "limited-session"},
      {kind: "starter", level: "use", sessionId: "limited-session"},
    ],
  });
  await sql`UPDATE role_entries SET level='manage' WHERE role_id=${view!.id}`;
  const enforcement = await resolveAgentEffectivePermission(sql, "limited-session");
  for (const folderId of folders) {
    const session = await app.inject({url: explain, query: {...sessionQuery, folderId}});
    expect(session.json()).toMatchObject({level: "use", decidingTerm: "starter",
      invokerChain: [{sessionId: "limited-session", userId: starter!.id}]});
    expect(session.json().level).toBe([...levels].reverse().find(level =>
      level !== "none" && enforcement.access.policy?.allows(folderId, level)));
  }
  await sql`UPDATE users SET disabled=true WHERE id=${owner!.id}`;
  const disabled = await app.inject({url: explain, query: {...sessionQuery, folderId: folders[2]}});
  expect(disabled.json()).toMatchObject({level: "none", decidingTerm: "owner", unavailable: "disabled"});
  const reads = await sql`SELECT reason, item_id FROM audit_entries
    WHERE entry_type='read' AND action='access.explain' AND user_id=${admin} AND reason IS NOT NULL`;
  expect(reads).toEqual(expect.arrayContaining([
    {reason: "Explained agent profile limited-agent", item_id: folders[2]},
    {reason: "Explained session limited-session", item_id: folders[2]},
  ]));
});

it("evaluates access to a profile item through the profile-use policy", async () => {
  const { sql } = db;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('Profile use') RETURNING id`;
  await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
    VALUES ('profile-item','Profile item',${admin})`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    VALUES (${role!.id},'user',${member})`;
  const query = {userId: member, profileItemId: "profile-item"};
  const denied = await app.inject({url: explain, query});
  expect(denied.json()).toEqual({profileItemId: "profile-item", allowed: false});
  await sql`INSERT INTO role_entries(role_id,resource_kind,agent_profile_id,level)
    VALUES (${role!.id},'agent_profile','profile-item','use')`;
  const granted = await app.inject({url: explain, query});
  expect(granted.json()).toEqual({profileItemId: "profile-item", allowed: true});
  const unknown = await app.inject({url: explain, query: {sessionId: "unknown", profileItemId: "profile-item"}});
  expect(unknown.statusCode).toBe(404);
});

const resolve = createBackendPermissionResolver(async () => db.sql as unknown as LivePostgresSql, async () => "oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
const personal = "a0000000-0000-4000-8000-000000000001";
const team = "b0000000-0000-4000-8000-000000000002";
const use = {backendId: "claude", action: "use"} as const;
const custom = {...use, customEndpoint: "1"} as const;
const backendApp = Fastify();
beforeAll(() => {
  registerAccessExplainRoutes(backendApp, {
    roleSql: async () => db.sql as unknown as LivePostgresSql,
    currentEmail: req => req.headers["x-member"] ? "access-person@example.test" : "access-admin@example.test",
    isAdminEmail: email => email === "access-admin@example.test",
    backendPermissions: resolve,
    connectedNodes: () => ["Studio", "Office", "Other"].map(nodeId => ({
      nodeId, capabilities: {non_admin_sandbox_v1: nodeId !== "Office"},
      supportedBackends: nodeId === "Other" ? ["codex"] : ["claude", "codex"],
    } as unknown as NodeConnectionSnapshot)),
  });
});
afterAll(async () => { await backendApp.close(); });

async function fixture(name: string) {
  const {sql} = db;
  const [u] = await sql`INSERT INTO users(email) VALUES (${name+"@example.test"}) RETURNING id`;
  const [r,g] = await sql`INSERT INTO roles(name) VALUES (${name}),(${name+" group"}) RETURNING id`;
  const [group] = await sql`INSERT INTO groups(name) VALUES (${"Contractors "+name}) RETURNING id`;
  const userId = u!.id as string;
  await sql`INSERT INTO group_members(group_id,user_id) VALUES(${group!.id},${userId})`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (${r!.id},'user',${userId}),(${g!.id},'group',${group!.id})`;
  async function rule(effect: string, key: string | null = null, level = "use", viaGroup = false, root = false) {
    await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,account_label,level,effect)
      VALUES(${viaGroup ? g!.id : r!.id},${root ? "backend_root" : key ? "backend_account" : "backend"},
        ${root ? null : "claude"},${key},${key ? key === personal ? "Personal" : "Team" : null},${level},${effect})`;
  }
  async function check(target: BackendTarget, expected: boolean, deciding: string | null) {
    const result = await answer({userId, ...target});
    const policy = await resolve({kind:"user",id:userId});
    const actual = target.customEndpoint ? policy.canUseCustomEndpoint()
      : target.action === "manage" ? target.accountKey ? policy.canSetUp("claude", target.accountKey) : policy.canManageAny("claude")
      : target.accountKey ? policy.explain(target.backendId, "use", target.accountKey).allowed
      : policy.useScope(target.backendId);
    if (typeof actual === "boolean") expect(result.allowed).toBe(actual);
    else expect(result.scope).toEqual(actual);
    expect(result.allowed).toBe(expected);
    expect(result.deciding?.role_name ?? null).toBe(deciding);
    return result;
  }
  return {userId, rule, check, role:r!.id};
}
async function answer(query: Record<string,string>) {
  const response = await backendApp.inject({url:explain,query});
  expect(response.statusCode, response.body).toBe(200);
  expect(response.body).not.toMatch(/oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|identity_hash/);
  return response.json();
}
it.each([["team", team, true], ["personal", personal, false]] as const)("Engineering exception for %s", async (name,key,allowed) => {
  const f = await fixture(name);
  await f.rule("allow");
  await f.rule("deny",personal);
  const result = await f.check({...use, accountKey:key},allowed,name);
  expect(result.deciding).toMatchObject({effect:allowed?"allow":"deny", account_key:allowed?null:personal});
  expect((await f.check(use,true,name)).scope).toEqual({kind:"all_except",deniedAccountIds:[personal]});
});
it("shows the group Deny overriding direct all-backends Use", async () => {
  const f = await fixture("direct");
  await f.rule("allow",null,"use",false,true);
  await f.rule("deny",personal,"use",true);
  const result = await f.check({...use,accountKey:personal},false,"direct group");
  expect(result.deciding.group_name).toBe("Contractors direct");
  expect(result.roles).toMatchObject([{role_name:"direct",overridden:true},{role_name:"direct group",decided:true}]);
  await f.check(custom,true,"direct");
});
it("honors Claude Deny above a single Allow, including custom endpoints", async () => {
  const f = await fixture("ancestor");
  await f.rule("deny");
  await f.rule("allow",team,"use",true);
  expect((await f.check({...use,accountKey:team},false,"ancestor")).roles[1].overridden).toBe(true);
  await f.check(custom,false,"ancestor");
});
it("names the denied Set up exception", async () => {
  const f = await fixture("setup");
  await f.rule("allow",null,"manage");
  await f.rule("deny",personal,"manage");
  const setup = {...use,action:"manage"} as const;
  expect((await f.check({...setup,accountKey:personal},false,"setup")).deciding.account_key).toBe(personal);
  expect((await f.check(setup,true,"setup")).scope.deniedAccountIds).toEqual([personal]);
});
it("allows Set up independently of Use", async () => {
  const f = await fixture("independent");
  await f.rule("allow",null,"manage");
  await f.rule("deny",personal);
  expect((await f.check({...use,accountKey:personal,action:"manage"},true,"independent")).sandbox).toBeUndefined();
  await f.check({...use,accountKey:personal},false,"independent");
});
it("distinguishes single-account grants from no grants and disabled people", async () => {
  const f = await fixture("single");
  await f.check(custom,false,null);
  await f.rule("allow",team);
  expect((await f.check(custom,false,null)).singleAccountOnly).toBe(true);
  expect((await f.check(use,true,"single")).scope.accountIds).toEqual([team]);
  await db.sql`UPDATE users SET disabled=true WHERE id=${f.userId}`;
  expect(await f.check({...use,accountKey:team},false,null)).toMatchObject({disabled:true,sandbox:{computers:[]}});
});
it("allows custom Claude despite an account exception", async () => {
  const f = await fixture("custom");
  await f.rule("allow");
  await f.rule("deny",personal);
  await f.check(custom,true,"custom");
});
it("skips a group Deny for Admin and lists supported computers", async () => {
  const f = await fixture("superuser");
  await f.rule("deny",null,"use",true);
  await db.sql`UPDATE users SET is_admin=true WHERE id=${f.userId}`;
  expect(await f.check({...use,accountKey:personal},true,null)).toMatchObject({admin:true,sandbox:{computers:["Studio","Office"]}});
});
it("uses the teammate steering limit and the profile intersection", async () => {
  const {sql} = db;
  const f = await fixture("steerer");
  await f.rule("allow");
  await f.rule("deny",personal);
  const [p] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('backend-agent','Backend agent',${admin}) RETURNING principal_id`;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('Profile backend') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'agent_profile',${p!.principal_id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,level,effect) VALUES (${role!.id},'backend','claude','use','allow')`;
  await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,status) VALUES('backend-session','backend-agent',${admin},'running')`;
  await sql`INSERT INTO steering_launch_invokers VALUES('session','backend-session',ARRAY[${f.userId}::uuid],'{}')`;
  const sessionId = "backend-session";
  const actual = await resolveAgentEffectivePermission(sql,sessionId);
  const result = await answer({sessionId,...use,accountKey:personal});
  expect(result).toMatchObject({allowed:false,deciding:{role_name:"steerer"},scope:(await actual.resolveAccountScopes(resolve)).claude});
  expect(result.terms).toContainEqual(expect.objectContaining({kind:"steering",limits:true,allowed:false}));
  const owner = await resolve({kind:"user",id:admin});
  const profile = await resolve({kind:"agent_profile",id:p!.principal_id});
  const agent = await answer({agentProfileId:"backend-agent",...use});
  expect(agent.scope).toEqual(intersectAccountScopes(owner.useScope("claude"),profile.useScope("claude")));
  expect(agent.terms[1].name).toBe("Backend agent");
  await sql`UPDATE role_entries SET resource_kind='backend_account',account_key=${personal} WHERE role_id=${role!.id}`;
  expect(await answer({sessionId,...use})).toMatchObject({noCommon:true,allowed:false,scope:(await actual.resolveAccountScopes(resolve)).claude});
  await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect)
    VALUES (${role!.id},'backend_account','claude',${team},'use','allow')`;
  expect(await answer({sessionId,...use})).toMatchObject({allowed:true,deciding:{account_key:team},
    scope:(await actual.resolveAccountScopes(resolve)).claude});
});
it("checks sandbox separately, protects identities and validates targets", async () => {
  const f = await fixture("sandbox");
  await db.sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,account_identity_hash,level,effect)
    VALUES(${f.role},'backend_account','codex','node:office','oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','use','allow')`;
  expect((await f.check(use,false,null)).sandbox).toEqual({computers:["Studio"],adminOnly:false});
  expect((await f.check({backendId:"codex",action:"use",accountKey:"node:office"},true,"sandbox")).sandbox.adminOnly).toBe(true);
  const subjects = await backendApp.inject({url:"/api/admin/access/subjects"});
  expect(subjects.body).not.toMatch(/oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|identity_hash/);
  expect(subjects.json().savedAccounts).toContainEqual(expect.objectContaining({key:"node:office"}));
  const query = {userId:f.userId,...use};
  const invalid: Record<string,string>[] = [{folderId:"f"},{customEndpoint:"1",accountKey:team},{customEndpoint:"1",action:"manage"},{customEndpoint:"1",backendId:"codex"}];
  for (const extra of invalid) {
    expect((await backendApp.inject({url:explain,query:{...query,...extra}})).statusCode).toBe(400);
  }
  expect((await backendApp.inject({url:explain,query,headers:{"x-member":"1"}})).statusCode).toBe(403);
  expect((await app.inject({url:explain,query})).statusCode).toBe(503);
});

import { createAgentAccessProvider } from "../src/admin/agent_access.js";
import { registerSetupChecks } from "../src/admin/backend_setup_checks.js";
it("matches agent setup enforcement even with explicit manage grants", async () => {
  const { sql } = db;
  const f = await fixture("setup-owner");
  await f.rule("allow", null, "manage");
  const [profile] =
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('setup-test','Setup test',${f.userId}) RETURNING principal_id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${f.role},'agent_profile',${profile!.principal_id})`;
  await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,status) VALUES('setup-test','setup-test',${admin},'running')`;
  const app = Fastify();
  registerSetupChecks(
    app,
    createAgentAccessProvider({
      auth: { configuredToken: "fixture", nodeCredentials: null },
      provider: {
        currentEmail: () => "member@test",
        isAdminEmail: async (email) => email === "access-admin@example.test",
      },
      resolveSessionOwner: async (id) => ({
        ownerEmail: "access-admin@example.test",
        callerInfo: {},
        access: (await resolveAgentEffectivePermission(sql, id)).access,
      }),
    }),
    {},
  );
  app.post("/api/claude-auth/central/logins", async () => ({ ok: true }));
  try {
    for (const stage of ["member", "admin-owner", "admins"]) {
      if (stage === "admin-owner")
        await sql`UPDATE agent_profiles SET owner_user_id=${admin} WHERE agent_id='setup-test'`;
      if (stage === "admins")
        await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
      const allowed = stage === "admins";
      for (const key of ["", personal]) {
        const target = { backendId: "claude", action: "manage", ...(key ? { accountKey: key } : {}) };
        expect((await answer({ userId: f.userId, ...target })).allowed).toBe(true);
        for (const subject of [{ sessionId: "setup-test" }, { agentProfileId: "setup-test" }] as Record<
          string,
          string
        >[]) {
          const result = await answer({ ...subject, ...target });
          expect(result).toMatchObject({
            allowed,
            noCommon: false,
            deciding: null,
            scope: allowed ? { kind: "all" } : { kind: "accounts", accountIds: [] },
          });
          for (const term of result.terms) {
            if (term.admin) expect(term.allowed).toBe(true);
            else
              expect(term).toMatchObject({
                allowed: false,
                limits: true,
                deciding: null,
                accountRules: [],
                scope: { kind: "accounts", accountIds: [] },
              });
          }
        }
        const check = await app.inject({
          method: "POST",
          url: "/api/claude-auth/central/logins",
          headers: { authorization: "Bearer fixture", "x-soulstream-agent-session-id": "setup-test" },
          payload: key ? { account_id: key } : {},
        });
        expect(check.statusCode, check.body).toBe(allowed ? 200 : 403);
        if (!allowed) expect(check.json().code).toBe("BACKEND_SETUP_DENIED");
      }
    }
  } finally {
    await app.close();
  }
});

it("explains Own home and refuses another person's home", async () => {
  const [other] = await db.sql`INSERT INTO users(email) VALUES ('other@home.test') RETURNING id`;
  await db.sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES
    ('own-home','My home','home',${member}),('other-home','Other home','home',${other!.id})`;
  const own = await app.inject({url: explain, query: {userId:member,folderId:"own-home"}});
  expect(own.json()).toMatchObject({level:"manage",ownHome:true,decidingEntry:null});
  const refused = await app.inject({url: explain, query: {userId:member,folderId:"other-home"}});
  expect(refused.json()).toMatchObject({level:"none",decidingEntry:null});
  expect(refused.json().ownHome).toBeUndefined();
});

it("explains Settings roles for people, including the granting group", async () => {
  const { sql } = db;
  const [group] = await sql`INSERT INTO groups(name) VALUES ('Auditors') RETURNING id`;
  await sql`INSERT INTO group_members(group_id,user_id) VALUES (${group!.id},${member})`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${denyRole},'group',${group!.id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level)
    VALUES (${denyRole},'settings_tab','audit_log','allow','view')`;
  const ask = (subject: Record<string, string>) => app.inject({ url: explain, query: { ...subject, settingsId: "audit_log" } });
  expect((await ask({ userId: member })).json()).toMatchObject({ allowed: true, grants: expect.arrayContaining([
    expect.objectContaining({ roleName: "Stop at Parent", groupName: "Auditors" }),
    expect.objectContaining({ roleName: "Stop at Parent", groupName: null }),
  ]) });
  expect((await ask({ userId: admin })).json()).toMatchObject({ allowed: true, admin: true });
  expect((await ask({ agentProfileId: "agent" })).statusCode).toBe(400);
  expect((await ask({ sessionId: "session" })).statusCode).toBe(400);
  await sql`UPDATE users SET disabled=true WHERE id=${member}`;
  expect((await ask({ userId: member })).json()).toMatchObject({ allowed: false, disabled: true });
});
