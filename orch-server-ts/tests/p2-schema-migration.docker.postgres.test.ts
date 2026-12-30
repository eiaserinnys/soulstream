import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";
import { fixture, owners } from "./p2_fixture.js";

it("matches the live resolver and preserves folder grants", async () => {
  const { sql, cleanup, notices, migrate } = await fixture();
  try {
    const before = await owners(sql, createSessionOwnerResolver);
    expect(before.child).toBe("limited@test");
    expect(before.alias).toBe("renamed@test");
    await migrate();
    const actual =
      await sql`select session_id,email from sessions left join users on created_by_user_id=id`;
    expect(
      Object.fromEntries(actual.map((r) => [r.session_id, r.email])),
    ).toEqual(before);
    expect(
      await sql`select email,system_key,migration_owner_user_id=u.id as own,resource_kind,resource_id,level,allowed_folder_ids
      from users u join role_assignments a on principal_id=u.id and principal_kind='user'
      join roles r on r.id=a.role_id left join role_entries e on e.role_id=r.id order by email`,
    ).toMatchObject([
      { email: "admin@test", system_key: "admin" },
      {
        email: "limited@test",
        own: true,
        resource_kind: "folder",
        resource_id: "yes",
        level: "manage",
        allowed_folder_ids: ["yes", "missing"],
      },
      {
        email: "linked@test",
        system_key: "default_users",
        resource_kind: "folder_root",
        resource_id: null,
        level: "manage",
        allowed_folder_ids: [],
      },
      { email: "renamed@test", system_key: "admin" },
    ]);
    expect(notices.join(" ")).toContain("linked@test");
    for (const table of ["recurring_jobs", "webhook_subscriptions"]) {
      expect(
        await sql`select email from ${sql(table)} join users u on u.id=owner_user_id`,
      ).toMatchObject([{ email: "limited@test" }]);
    }
  } finally {
    await cleanup();
  }
}, 60000);

it("uses dashboard creators and blocks deletion of owners", async () => {
  const { sql, cleanup, migrate } = await fixture();
  try {
    await sql`insert into folder_operations
      (id, folder_id, target_kind, target_id, operation_type, actor_kind, actor_user_id)
      values ('f','yes','folder','yes','create_folder','user','linked@test'),
             ('c','yes','card','card','create_card','user',' LINKED@test '),
             ('e','no','folder','no','rename_folder','user','linked@test')`;
    await migrate();
    const ownership = () => sql`
      select f.created_by_user_id as folder_owner, c.created_by_user_id as card_owner,
             s.created_by_user_id as session_owner
      from folders f join cards c on c.folder_id=f.id cross join sessions s
      where f.id='yes' and c.id='card' and s.session_id='object'`;
    const id = (await sql`select id from users where email='linked@test'`)[0]!.id;
    expect(await ownership()).toEqual([{ folder_owner: id, card_owner: id, session_owner: id }]);
    expect(await sql`select email from folders f join users u on u.id=f.created_by_user_id where f.id='no'`)
      .toEqual([{ email: "admin@test" }]);
    await expect(sql`delete from users where id=${id}`).rejects.toMatchObject({ code: "23503" });
    expect(await ownership()).toEqual([{ folder_owner: id, card_owner: id, session_owner: id }]);
  } finally {
    await cleanup();
  }
}, 60000);

it("deletes a restricted user with only a migrated role and group membership", async () => {
  const { sql, cleanup, migrate } = await fixture();
  try {
    const [user] = await sql`insert into users(email, is_admin, allowed_folder_ids)
      values ('roles-only@test', false, '{yes}') returning id`;
    await migrate();
    const [role] = await sql`select r.id from roles r
      join role_entries e on e.role_id=r.id
      join role_assignments a on a.role_id=r.id
      where r.migration_owner_user_id=${user!.id} and e.resource_id='yes'
        and a.principal_kind='user' and a.principal_id=${user!.id}`;
    expect(role).toBeDefined();
    const [group] = await sql`insert into groups(name) values ('team') returning id`;
    await sql`insert into group_members(group_id, user_id) values (${group!.id}, ${user!.id})`;

    expect(await sql`delete from users where id=${user!.id} returning id`).toEqual([user]);
    expect(await sql`select id from roles where id=${role!.id}`).toHaveLength(0);
    expect(await sql`select id from role_entries where role_id=${role!.id}`).toHaveLength(0);
    expect(await sql`select id from role_assignments where role_id=${role!.id}`).toHaveLength(0);
    expect(await sql`select user_id from group_members where user_id=${user!.id}`).toHaveLength(0);
    expect(await sql`select id from groups where id=${group!.id}`).toEqual([group]);
  } finally {
    await cleanup();
  }
}, 60000);

it("preserves existing rows and enforces home and page ownership", async () => {
  const { sql, cleanup, migrate } = await fixture();
  try {
    await migrate();
    await sql`insert into pages(id,title) values ('old','Existing page')`;
    const folders = await sql`select id from folders order by id`;
    const pages = await sql`select id from pages order by id`;
    await sql.unsafe(readFileSync(new URL(
      "../../packages/db-schema/sql/migrations/047_home_page_folders.sql", import.meta.url,
    ), "utf8"));
    expect(await sql`select id,kind,home_user_id from folders order by id`)
      .toEqual(folders.map(({ id }) => ({ id, kind: "normal", home_user_id: null })));
    expect(await sql`select id,folder_id,created_by_user_id from pages order by id`)
      .toEqual(pages.map(({ id }) => ({ id, folder_id: null, created_by_user_id: null })));

    const owner = (await sql`insert into users(email) values ('home@test') returning id`)[0]!.id;
    const add = (id: string, kind: string, user: string | null) => sql`
      insert into folders(id,name,kind,home_user_id,created_by_user_id)
      select ${id}, ${id}, ${kind}, ${user}, id from users where email='admin@test'`;
    await add("home", "home", owner);
    await expect(add("another", "home", owner)).rejects.toMatchObject({ code: "23505" });
    await expect(add("missing", "home", null)).rejects.toMatchObject({ code: "23514" });
    await expect(add("invalid", "normal", owner)).rejects.toMatchObject({ code: "23514" });
    await add("people", "people_root", null);
    await expect(add("extra", "people_root", null)).rejects.toMatchObject({ code: "23505" });
    await expect(sql`delete from users where id=${owner}`).rejects.toMatchObject({ code: "23503" });
    await sql`update pages set folder_id='home', created_by_user_id=${owner} where id='old'`;
    await sql`delete from folders where id='home'`;
    expect(await sql`select folder_id,created_by_user_id from pages where id='old'`)
      .toEqual([{ folder_id: null, created_by_user_id: owner }]);
    await sql`delete from users where id=${owner}`;
    expect(await sql`select created_by_user_id from pages where id='old'`)
      .toEqual([{ created_by_user_id: null }]);
  } finally {
    await cleanup();
  }
}, 60000);
