import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import {
  createIdentityAwareAdminUsersRepository,
  createLiveAdminUsersRouteProvider,
} from "../src/runtime/live_admin_users_route_provider.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { resolverFor } from "./sql_test_helpers.js";

it("refuses deletion of owners and assignees but deletes an unreferenced user", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const broadcastAccessChange = vi.fn();
    const repository = createIdentityAwareAdminUsersRepository({
      sqlResolver: resolverFor(sql as unknown as LivePostgresSql),
    });
    registerAdminUsersRoutes(app, {
      provider: createLiveAdminUsersRouteProvider({
        repository,
        currentEmail: () => "admin@example.test",
        isAdminEmail: () => true,
        listFolders: () => [],
        broadcastAccessChange,
      }),
    });
    await sql`insert into users(email) values
      ('admin@example.test'), ('creator@example.test'), ('assigned@example.test'), ('free@example.test'), ('session@example.test'), ('card@example.test')`;
    await sql`insert into folders(id,name,created_by_user_id)
      select 'f','Folder',id from users where email='creator@example.test'`;
    await sql`insert into cards(id,folder_id,position_key,title,assignee_user_id,created_by_user_id)
      select 'c','f','a','Card',id,(select id from users where email='creator@example.test') from users where email='assigned@example.test'`;
    await sql`insert into sessions(session_id,created_by_user_id)
      select 'owned',id from users where email='session@example.test'`;
    await sql`insert into cards(id,folder_id,position_key,title,created_by_user_id)
      select 'owned','f','b','Owned',id from users where email='card@example.test'`;
    const references = () => sql`
      select creator.email as owner, assigned.email as assignee from folders f
      join cards c on c.folder_id=f.id join users creator on creator.id=f.created_by_user_id
      join users assigned on assigned.id=c.assignee_user_id where c.id='c'`;
    const remove = (name: string) => app.inject({
      method: "DELETE", url: `/api/admin/users/${name}@example.test`,
    });
    for (const name of ["creator", "assigned", "session", "card"]) {
      const response = await remove(name);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        detail: "This user is still referenced by existing records. Disable the user instead.",
      });
      expect(await sql`select session_id from sessions where session_id='owned'`).toHaveLength(1);
      expect(await sql`select id from cards where id='owned'`).toHaveLength(1);
      expect(await references()).toEqual([
        { owner: "creator@example.test", assignee: "assigned@example.test" },
      ]);
    }
    expect(broadcastAccessChange).not.toHaveBeenCalled();
    const [subject] = await sql`select id from users where email='free@example.test'`;
    expect((await remove("free")).statusCode).toBe(200);
    expect(await sql`select a.subject_user_id, a.result, u.email from audit_entries a
      join users u on a.user_id=u.id where a.action='user.delete'`).toEqual([
      { subject_user_id: subject?.id, result: "allowed", email: "admin@example.test" },
    ]);
    expect(await sql`select id from users where email='free@example.test'`).toHaveLength(0);
    expect(broadcastAccessChange).toHaveBeenCalledOnce();
  } finally {
    await app.close();
    await cleanup();
  }
}, 60000);
