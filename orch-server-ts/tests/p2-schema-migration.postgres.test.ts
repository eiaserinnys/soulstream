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
