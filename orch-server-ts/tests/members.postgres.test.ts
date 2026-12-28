import { PageRepository } from "../src/page/page_repository.js";
import { PageYjsService } from "../src/page/page_service.js";
import { registerPageBrowserRoutes } from "../src/page/page_browser_routes.js";
import { executePageTool } from "../src/mcp/page_handlers.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { invitations, invitationHash } from "../src/auth/invitations.js";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import { createIdentityAwareAdminUsersRepository, createLiveAdminUsersRouteProvider } from "../src/runtime/live_admin_users_route_provider.js";
import { ensureHome, installHomeRetry } from "../src/folders/homes.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { saveMultiUser } from "../src/settings/multi_user.js";
import { FolderProjectIdentityService } from "../src/folders/folder_project_identity_service.js";
import { SqlFolderProjectIdentityRepository } from "../src/folders/folder_project_identity_repository.js";
import { randomUUID } from "node:crypto";

it("retries Knowledge independently and grants only the chosen Members role", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const live = sql as unknown as LivePostgresSql;
  const resolver = { resolveSql: async () => live, close: async () => {} };
  const app = Fastify();
  try {
    const admin = "admin@example.org";
    await sql`INSERT INTO users(email,is_admin) VALUES (${admin},true)`;
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject,last_login_at)
      SELECT id,'ldap','directory',email,now() FROM users WHERE email=${admin}`;
    const invites = invitations(resolver, { enabled: async () => false }, async () => false);
    const provider = createLiveAdminUsersRouteProvider({
      repository: createIdentityAwareAdminUsersRepository({ sqlResolver: resolver }),
      currentEmail: () => admin, isAdminEmail: () => true, listFolders: async () => [],
      broadcastAccessChange: () => {},
    });
    registerAdminUsersRoutes(app, { provider, invitations: invites });
    const url = "/api/admin/invitations";
    const list = async () => (await app.inject(url)).json();
    const post = (email: string, fields: object) => app.inject({ method: "POST", url, payload: { email, ...fields } });
    const guest = "guest@example.org";
    const jwt: import("../src/auth/auth_routes.js").AuthJwtHelper = { issueToken: () => "token", verifyToken: () => null };
    const sync = { hydratePage: async () => {} };
    installHomeRetry(jwt, email => ensureHome(live, email, sync));
    const login = () => jwt.issueToken({ email: admin });
    const knowledge = () => sql`SELECT id,name,parent_folder_id FROM folders WHERE kind='knowledge'`;
    const members = () => sql`SELECT id,name FROM roles WHERE system_key='members'`;
    await login();
    expect(await knowledge()).toEqual([]);
    expect(await members()).toEqual([]);
    expect(await list()).toMatchObject({ membersAvailable: false });
    const unavailable = async () => {
      const response = await post(guest, { members: true });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("MEMBERS_UNAVAILABLE");
    };
    await unavailable();
    await saveMultiUser(sql, admin, true, 0);
    await unavailable();
    const [root] = await sql`SELECT id FROM roles WHERE system_key='admin'`;
    for (const fields of [{ members: "true" }, { members: null }, { role_id: root!.id }, { roleId: root!.id }])
      expect((await post(guest, fields)).statusCode).toBe(400);
    expect(await sql`SELECT id FROM invitations`).toEqual([]);
    const folders = new FolderProjectIdentityService({ ...sync, repository: new SqlFolderProjectIdentityRepository(resolver) });
    await folders.create({ name: "Knowledge", actor: { actorKind: "system" }, idempotencyKey: randomUUID() });
    await sql`ALTER TABLE folders ADD CONSTRAINT simulate_failure CHECK(kind <> 'knowledge')`;
    await login();
    expect(await knowledge()).toEqual([]);
    expect(await sql`SELECT id FROM folders WHERE kind='home'`).toHaveLength(1);
    await sql`ALTER TABLE folders DROP CONSTRAINT simulate_failure`;
    await Promise.all([login(), login()]);
    const [folder] = await knowledge();
    expect(await knowledge()).toEqual([{ id: folder!.id, name: expect.stringMatching(/^Knowledge \(/), parent_folder_id: null }]);
    const [role] = await members();
    expect(await members()).toEqual([{ id: role!.id, name: "Members" }]);
    const entries = () => sql`SELECT resource_kind,resource_id,level FROM role_entries WHERE role_id=${role!.id}`;
    expect(await entries()).toEqual([{ resource_kind: "folder", resource_id: folder!.id, level: "use" }]);
    expect(await sql`SELECT * FROM role_assignments WHERE role_id=${role!.id}`).toEqual([]);
    const accept = async (email: string, token: string, granted: boolean, provider: "oidc" | "ldap" = "oidc") => {
      expect(await invites.accept(invitationHash(token), provider, "issuer", email, email, true)).toBe(email);
      const [user] = await sql`SELECT id,is_admin FROM users WHERE email=${email}`;
      expect(user!.is_admin).toBe(false);
      expect(await sql`SELECT role_id FROM role_assignments WHERE principal_id=${user!.id}`).toEqual(granted ? [{ role_id: role!.id }] : []);
      expect(await sql`SELECT id FROM audit_entries WHERE action='role.assign' AND item_id=${user!.id}`).toHaveLength(granted ? 1 : 0);
      const policy = await readFolderPolicy(live, user!.id);
      expect(policy.visible).toEqual(granted ? [folder!.id] : []);
      expect(policy.allows(folder!.id, "use")).toBe(granted);
      return user!.id;
    };
    await post(guest, { members: true });
    const replacement = await post(guest, {});
    expect(await list()).toMatchObject({ membersAvailable: true, invitations: [{ email: guest, members: false }] });
    const plain = await accept(guest, replacement.json().token, false);
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'user',${plain} FROM roles WHERE system_key='default_users'`;
    expect((await readFolderPolicy(live, plain)).allows(folder!.id, "use")).toBe(true);
    const cards = new CardControlPlaneService(createFolderContentSqlAdapter(live), { appendEventTx: async () => 0 });
    let member;
    for (const kind of ["ldap", "oidc"] as const) {
      const email = kind + "@example.org";
      const res = await post(email, { members: true });
      expect(res.statusCode, res.body).toBe(201);
      expect((await list()).invitations).toMatchObject([{ members: true }]);
      member = await accept(email, res.json().token, true, kind);
      const card = await cards.createCard({ actorKind: "user", actorSessionId: null, actorUserId: member, folderId: folder!.id, title: "Question", request: "" });
      expect(card.operation.target_id).toBeTruthy();
    }
    await saveMultiUser(sql, admin, false, 1);
    expect((await list()).membersAvailable).toBe(false);
    expect((await readFolderPolicy(live, member)).visible).toEqual([folder!.id]);
    await sql`UPDATE roles SET name='Readers' WHERE id=${role!.id}`;
    await sql`DELETE FROM role_entries WHERE role_id=${role!.id}`;
    await saveMultiUser(sql, admin, true, 2);
    await login();
    expect(await members()).toEqual([{ id: role!.id, name: "Readers" }]);
    expect(await entries()).toEqual([]);
    for (const key of ["admin", "default_users", "deleted"]) {
      const email = "case-" + key + "@example.org";
      const res = await post(email, { members: true });
      expect(res.statusCode, res.body).toBe(201);
      if (key === "deleted") await sql`DELETE FROM roles WHERE id=${role!.id}`;
      else await sql`UPDATE invitations SET role_id=(SELECT id FROM roles WHERE system_key=${key}) WHERE email=${email}`;
      await accept(email, res.json().token, false);
    }
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);

it("protects Knowledge through the Admin page API and page tools", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const live = sql as unknown as LivePostgresSql;
  const resolver = { resolveSql: async () => live, close: async () => {} };
  const app = Fastify();
  const repository = new PageRepository(resolver);
  const folders = new FolderProjectIdentityService({
    repository: new SqlFolderProjectIdentityRepository(resolver),
    hydratePage: async () => {},
  });
  const service = new PageYjsService({ repository, mutateFolderIdentity: input => folders.mutateFromPage(input) });
  try {
    const email = "admin@example.org";
    await sql`INSERT INTO users(email,is_admin) VALUES (${email},true)`;
    await saveMultiUser(sql, email, true, 0);
    await ensureHome(live, email, { hydratePage: async () => {} });
    const [row] = await sql`SELECT id FROM folders WHERE kind='knowledge'`;
    const access = async () => ({ restricted: false as const });
    registerPageBrowserRoutes(app, {
      service, reads: repository, pageAccess: () => repository.pageAccess(),
      resolveUser: async () => ({ email }), resolveAccess: access,
    });
    const url = "/api/pages/" + row!.id;
    for (const op of [{ op: "rename_page", title: "Changed" }, { op: "set_page_archived", archived: true }]) {
      const current = (await app.inject(url)).json();
      const payload = { expected_version: current.page.version, expected_state_vector: current.state_vector,
        operations: [op], idempotency_key: randomUUID() };
      const res = await app.inject({ method: "POST", url: url + "/operations", payload });
      expect(res.statusCode, res.body).toBe(403);
      expect(res.body).toContain("BUILT_IN_FOLDER");
      const result = await executePageTool(
        { pages: { service, logger: app.log }, cards: { resolveAccess: access } } as never,
        "batch_page_operations", { expected_version: current.page.version, operations: [op], idempotency_key: "batch_page_operations:" + email + ":" + randomUUID(), page_id: row!.id },
        { principal: "external", oauthPerson: { email } } as never, () => {},
      );
      expect(result.structuredContent?.code, JSON.stringify(result)).toBe("BUILT_IN_FOLDER");
    }
  } finally {
    await app.close();
    await service.close();
    await db.cleanup();
  }
}, 60000);
