import { PageRepository } from "../src/page/page_repository.js";
import { PageYjsService } from "../src/page/page_service.js";
import { openLivePageDocument } from "./page/page_live_document.js";
import { CardRepository } from "../src/cards/control_plane/card_repository.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { FolderControlPlaneService } from "../src/folders/folder_control_plane_service.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { folderObjectHandlers } from "../src/mcp/folder_object_handlers.js";
import { createBoardLocalPorts } from "../src/mcp/board_local_ports.js";
import { CatalogService } from "../src/mcp/board_catalog_service.js";
import { invitations, invitationHash } from "../src/auth/invitations.js";
import { createIdentityAwareAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { it, expect, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerMultiUserRoutes } from "../src/admin/multi_user_routes.js";
import { ensureHome, installHomeRetry } from "../src/folders/homes.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { FolderProjectIdentityService } from "../src/folders/folder_project_identity_service.js";
import { SqlFolderProjectIdentityRepository } from "../src/folders/folder_project_identity_repository.js";
import { HandoverGate } from "../src/runtime/handover_gate.js";
import { saveMultiUser } from "../src/settings/multi_user.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("provisions private homes only on opt-in and protects their identities while off", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const live = sql as unknown as LivePostgresSql;
  const app = Fastify();
  const resolver = { resolveSql: async () => live, close: async () => {} };
  const pages = new PageYjsService({ repository: new PageRepository(resolver) });
  const notifications: string[] = [];
  let broadcasts = 0;
  const sync = {
    hydratePage: (id: string) => pages.hydrateCommittedPage("page:" + id),
    onCommitted: async () => {
      broadcasts++;
    },
    onPageUpdated: ({ pageId }: { pageId: string }) => {
      notifications.push(pageId);
    },
  };
  const provisionHome = (email: string) => ensureHome(live, email, sync);
  async function editOpenPage(id: string, change: () => Promise<unknown>) {
    const doc = await openLivePageDocument(pages, id);
    const before = broadcasts;
    notifications.length = 0;
    try {
      await change();
      expect(broadcasts).toBeGreaterThan(before);
      expect(notifications).toContain(id);
      const [row] = await sql`SELECT version, title FROM pages WHERE id=${id}`;
      expect((await pages.getPage(id)).page).toMatchObject({ title: row!.title, version: Number(row!.version) });
      const edits = async () =>
        (await sql`SELECT count(*)::int AS count FROM board_yjs_updates WHERE document_name=${"page:" + id}`)[0]!
          .count;
      const previous = await edits();
      doc.edit((d) => {
        d.getMap("edit").set("marker", randomUUID());
      });
      await expect.poll(edits, { timeout: 5000 }).toBeGreaterThan(previous);
    } finally {
      await doc.close();
    }
  }
  try {
    await sql`INSERT INTO users(email, display_name, is_admin, disabled) VALUES
      ('admin@test',null,true,false),('a@test','Twin',false,false),('b@test','Twin',false,false),('d@test',null,false,true)`;
    let legacy = true;
    let email = "a@test";
    let agent = false;
    registerMultiUserRoutes(
      app,
      {
        currentEmail: () => email,
        isAdminEmail: (e) => e === "admin@test",
        agentActor: () => (agent ? "admin@test" : null),
      },
      sql,
      () => legacy,
      provisionHome,
    );
    const url = "/api/admin/multi-user";
    const get = () => app.inject({ url });
    const put = (expectedVersion: number, enabled = true) =>
      app.inject({ method: "PUT", url, payload: { enabled, expectedVersion } });

    const users = createIdentityAwareAdminUsersRepository({ sqlResolver: resolver, provisionHome });
    const folders = new FolderProjectIdentityService({
      repository: new SqlFolderProjectIdentityRepository({
        resolveSql: async () => live,
        close: async () => {},
      }),
      ...sync,
    });
    const adapted = createFolderContentSqlAdapter(live);
    const cards = new CardControlPlaneService(adapted, { appendEventTx: async () => 0 });
    const host = new FolderControlPlaneService(adapted);
    const hostOptions = {
      serviceProvider: async () => host,
      identity: folders,
      cardServiceProvider: async () => cards,
      nodeCredentials: null,
      authBearerToken: "fixture",
    };
    const options = {
      folders: hostOptions,
      board: { host: {} },
      cards: { resolveAccess: async () => ({ restricted: false }) },
    } as never;
    const context = { callerSessionId: "fixture" } as never;
    const ports = createBoardLocalPorts(options, context);
    const catalog = new CatalogService(
      ports.store,
      { emitCatalogUpdated: async () => {} },
      ports.mutations,
      ports.folders,
    );
    registerFolderRoutes(app, {
      ...hostOptions,
      projectIdentityService: folders,
      controlPlaneServiceProvider: async () => host,
      resolveDashboardUserId: () => email,
      provider: {
        listFolders: async () =>
          sql<
            { id: string; parentFolderId: string | null }[]
          >`SELECT id,parent_folder_id AS "parentFolderId" FROM folders`,
        listSessionAssignments: async () => ({}),
      },
      accessProvider: {
        resolveAccess: async () => {
          const user = (await users.findUserByEmail(email))!;
          return { restricted: !user.isAdmin, allowedFolderIds: user.allowedFolderIds, policy: user.policy };
        },
      },
    });
    expect((await get()).statusCode).toBe(403);
    expect((await put(0)).statusCode).toBe(403);
    email = "admin@test";
    agent = true;
    expect((await get()).statusCode).toBe(403);
    expect((await put(0)).statusCode).toBe(403);
    agent = false;
    expect((await put(0)).json().code).toBe("LEGACY_SERVICE_ACCESS_ENABLED");
    legacy = false;
    const invites = invitations(resolver, { enabled: async () => false }, async () => false, provisionHome);
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject,last_login_at) SELECT id,'ldap','directory',email,now() FROM users WHERE is_admin`;
    async function join(address: string) {
      const { token } = await invites.create(email, address);
      expect(await invites.accept(invitationHash(token), "oidc", "issuer", address, address, true)).toBe(address);
    }
    await join("early@example.org");
    const jwt: import("../src/auth/auth_routes.js").AuthJwtHelper = {
      issueToken: () => "signed-in",
      verifyToken: () => null,
    };
    installHomeRetry(jwt, provisionHome);
    expect(await jwt.issueToken({ email })).toBe("signed-in");
    expect(await sql`SELECT id FROM folders WHERE kind <> 'normal'`).toHaveLength(0);
    const operation = () => ({ actor: { actorKind: "system" as const }, idempotencyKey: randomUUID() });
    for (const name of ["People", "Home: Twin"]) await folders.create({ ...operation(), name });
    const saves = await Promise.all([put(0), put(0)]);
    expect(saves.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const state = (await get()).json();
    expect(state.people.every((p: { homeFolderId: string }) => p.homeFolderId)).toBe(true);
    expect(state.people.map((p: { email: string }) => p.email)).not.toContain("d@test");
    const [knowledge] = await sql`SELECT * FROM folders WHERE kind='knowledge'`;
    const roots = await sql`SELECT * FROM folders WHERE kind='people_root'`;
    expect(roots).toHaveLength(1);
    const homes = await sql`SELECT f.*,u.email FROM folders f JOIN users u ON u.id=f.home_user_id`;
    expect(homes).toHaveLength(state.people.length);
    expect(homes.every((h) => h.parent_folder_id === roots[0]!.id)).toBe(true);
    expect(homes.find((h) => h.email === email)?.name).toBe("Home: admin");
    const a = homes.find((h) => h.email === "a@test")!;
    const b = homes.find((h) => h.email === "b@test")!;
    const visible = (await readFolderPolicy(live, a.home_user_id)).visible;
    expect(visible).toContain(a.id);
    expect(visible).not.toContain(b.id);
    await editOpenPage(a.id, () => users.updateUser("a@test", { displayName: "New" }, email));
    expect((await sql`SELECT title FROM pages WHERE id=${a.id}`)[0]?.title).toBe("Home: New");
    expect((await sql`SELECT name FROM folders WHERE id=${a.id}`)[0]?.name).toBe("Home: New");
    expect((await put(1, false)).statusCode).toBe(200);
    const repository = new CardRepository(adapted);
    await expect(
      adapted.begin((tx) => repository.patchFolderTx(tx, b.id, { archived: true }, Number(b.version))),
    ).rejects.toMatchObject({ code: "BUILT_IN_FOLDER" });
    const child = await folders.create({ ...operation(), name: "Inside", parentFolderId: b.id });
    await expect(
      folders.mutateFromFolder({
        ...operation(),
        folderId: child.id,
        expectedVersion: 1,
        update: { name: "Ordinary" },
      }),
    ).resolves.toMatchObject({ folder: { name: "Ordinary" } });
    for (const viewer of ["admin@test", "b@test"]) {
      email = viewer;
      expect((await app.inject("/api/folders/" + b.id)).statusCode).toBe(200);
      expect((await app.inject("/api/folders/" + a.id)).statusCode).toBe(viewer === "b@test" ? 403 : 200);
      for (const f of [roots[0]!, b, knowledge!]) {
        const url = "/api/folders/" + f.id;
        const mutation = { expectedVersion: Number(f.version), idempotencyKey: randomUUID() };
        for (const response of [
          await app.inject({ method: "PUT", url, payload: { ...mutation, name: "Other" } }),
          await app.inject({ method: "PUT", url, payload: { ...mutation, parentFolderId: child.id } }),
          await app.inject({ method: "POST", url: url + "/archive", payload: mutation }),
          await app.inject({
            method: "PATCH",
            url: "/api/folders/reorder",
            payload: [{ id: f.id, sortOrder: 4, parentFolderId: child.id }],
          }),
        ]) {
          expect(response.statusCode, response.body).toBe(403);
          if (viewer === "admin@test") expect(response.json().detail.error.code).toBe("BUILT_IN_FOLDER");
        }
        await expect(catalog.deleteFolder(f.id)).rejects.toThrow("BUILT_IN_FOLDER");
        await expect(catalog.setFolderParent(f.id, child.id)).rejects.toThrow("BUILT_IN_FOLDER");
        for (const tool of [folderObjectHandlers.rename_folder, folderObjectHandlers.archive_folder]) {
          const result = await tool(
            options,
            { folder_id: f.id, expected_version: Number(f.version), idempotency_key: randomUUID(), name: "Other" },
            context,
          );
          expect(JSON.stringify(result)).toContain("BUILT_IN_FOLDER");
        }
        await expect(
          folders.mutateFromPage({
            pageId: f.id,
            expectedVersion: Number((await sql`SELECT version FROM pages WHERE id=${f.id}`)[0]!.version),
            command: { type: "rename_page", title: "Other" },
            actor: { actorKind: "system" },
            idempotencyKey: "rename_page:system:" + randomUUID(),
          }),
        ).rejects.toMatchObject({ code: "BUILT_IN_FOLDER" });
      }
    }
    email = "admin@test";
    for (const f of [roots[0]!, b, knowledge!]) {
      for (const patch of [
        { archived: true },
        { update: { name: "Other" } },
        { update: { parentFolderId: null } },
        { update: { sortOrder: 5 } },
      ]) {
        await expect(
          folders.mutateFromFolder({
            ...operation(),
            folderId: f.id,
            expectedVersion: Number(f.version),
            ...patch,
          }),
        ).rejects.toMatchObject({ code: "BUILT_IN_FOLDER" });
      }
    }
    await expect(
      folders.create({ ...operation(), name: "Blocked", parentFolderId: roots[0]!.id }),
    ).rejects.toMatchObject({ code: "BUILT_IN_FOLDER" });
    await expect(
      folders.mutateFromFolder({
        ...operation(),
        folderId: child.id,
        expectedVersion: 2,
        update: { parentFolderId: roots[0]!.id },
      }),
    ).rejects.toMatchObject({ code: "BUILT_IN_FOLDER" });
    expect((await put(2)).json().people).toEqual(
      state.people.map((p: { email: string }) => (p.email === "a@test" ? { ...p, displayName: "New" } : p)),
    );
    expect(
      await sql`SELECT f.id FROM folders f JOIN pages p ON p.id=f.project_page_id WHERE f.id=${child.id} AND f.parent_folder_id=${b.id} AND p.title='Ordinary'`,
    ).toHaveLength(1);
    await users.updateUser("d@test", { disabled: false }, email);
    const rootId = roots[0]!.id;
    const mounts = () => sql`SELECT l.target_page_id FROM block_links l JOIN blocks b ON b.id=l.source_block_id
      WHERE b.page_id=${rootId} AND l.link_kind='mount'`;
    const beforeJoin = await mounts();
    await editOpenPage(rootId, () => join("late@example.org"));
    const afterJoin = await mounts();
    expect(afterJoin).toHaveLength(beforeJoin.length + 1);
    const [joined] =
      await sql`SELECT project_page_id FROM folders JOIN users ON users.id=folders.home_user_id WHERE users.email='late@example.org'`;
    expect(afterJoin).toContainEqual({ target_page_id: joined!.project_page_id });
    const siblings =
      await sql`SELECT id FROM folders WHERE parent_folder_id IS NULL AND kind='normal' ORDER BY name`;
    const order = [siblings[1]!.id, rootId, siblings[0]!.id, knowledge!.id];
    const reorder = (payload: object[]) => app.inject({ method: "PATCH", url: "/api/folders/reorder", payload });
    const result = await reorder(order.map((id, sortOrder) => ({ id, sortOrder, parentFolderId: null })));
    expect(result.statusCode, result.body).toBe(200);
    const readOrder = () =>
      sql`SELECT id, sort_order FROM folders WHERE parent_folder_id IS NULL ORDER BY sort_order`;
    const saved = await readOrder();
    expect(saved).toEqual(order.map((id, sort_order) => ({ id, sort_order })));
    const refused = await reorder([
      { id: order[0], sortOrder: 7, parentFolderId: order[2] },
      { id: rootId, sortOrder: 8, parentFolderId: order[2] },
    ]);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().detail.error.code).toBe("BUILT_IN_FOLDER");
    expect(await readOrder()).toEqual(saved);
    expect((await get()).json().people.filter((p: { homeFolderId: string }) => !p.homeFolderId)).toEqual([]);
    await sql`ALTER TABLE folders ADD CONSTRAINT simulate_failure CHECK (name <> 'Home: retry')`;
    await join("retry@example.org");
    expect(await jwt.issueToken({ email: "retry@example.org" })).toBe("signed-in");
    await sql`INSERT INTO users(email) VALUES ('succeeds@example.org')`;
    const partial = await put(3);
    expect(partial.json()).toMatchObject({ enabled: true, version: 4 });
    expect(partial.json().people.filter((p: { homeFolderId: string }) => !p.homeFolderId)).toHaveLength(1);
    expect(
      (await get()).json().people.find((p: { email: string }) => p.email === "retry@example.org").homeFolderId,
    ).toBeNull();
    await sql`ALTER TABLE folders DROP CONSTRAINT simulate_failure`;
    await Promise.all([provisionHome("retry@example.org"), provisionHome("retry@example.org")]);
    expect(await sql`SELECT id FROM folders WHERE name='Home: retry'`).toHaveLength(1);
    expect((await put(4)).json().people.every((p: { homeFolderId: string }) => p.homeFolderId)).toBe(true);
    expect(await sql`SELECT id FROM audit_entries WHERE action LIKE 'multi_user.%'`).toHaveLength(5);
  } finally {
    await app.close();
    await pages.close();
    await db.cleanup();
  }
}, 60000);

it("waits for the page gate before committing People and home pages", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const live = sql as unknown as LivePostgresSql;
  const gate = new HandoverGate();
  const admission = vi.spyOn(gate, "run");
  try {
    await sql`INSERT INTO users(email, display_name, is_admin, disabled)
      VALUES ('admin@test', 'Admin', true, false)`;
    expect(await saveMultiUser(sql, "admin@test", true, 0)).toBe(true);
    const provisioning = ensureHome(live, "admin@test", { hydratePage: async () => {} }, gate);
    try {
      await expect.poll(() => admission.mock.calls.length).toBe(1);
      expect(await sql`SELECT id FROM pages WHERE title IN ('People', 'Home: Admin')`).toHaveLength(0);
    } finally {
      gate.open();
      await provisioning;
    }
    expect(await sql`SELECT id FROM pages WHERE title IN ('People', 'Home: Admin')`).toHaveLength(2);
  } finally {
    await db.cleanup();
  }
});
