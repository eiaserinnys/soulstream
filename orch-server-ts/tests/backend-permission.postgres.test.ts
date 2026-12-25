import { beforeAll, beforeEach, afterAll, it, expect } from "vitest";
import { allowsAccount } from "@soulstream/wire-schema/account-scope";
import {
  openIsolatedPostgres,
  type IsolatedPostgres,
} from "./isolated_postgres_harness.js";
import {
  accountKey,
  createBackendPermissionResolver,
} from "../src/session/backend_permission.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

let db: IsolatedPostgres;
let user: string, direct: string, group: string, profile: string;
let live: string | null = null;
const resolve = createBackendPermissionResolver(
  async () => db.sql as unknown as LivePostgresSql,
  async (node) => (node === "local" ? live : null),
);
const person = () => resolve({ kind: "user", id: user });
const personal = "a0000000-0000-4000-8000-000000000001";
const team = "b0000000-0000-4000-8000-000000000002";
beforeAll(async () => {
  db = await openIsolatedPostgres();
  const { sql } = db;
  const [u] =
    await sql`INSERT INTO users(email) VALUES ('engineer@test') RETURNING id`;
  user = u!.id;
  const [p] =
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('tester','Tester',${user}) RETURNING principal_id`;
  profile = p!.principal_id;
  const [r, s] =
    await sql`INSERT INTO roles(name) VALUES ('Engineering'),('Limited') RETURNING id`;
  direct = r!.id;
  group = s!.id;
  const [g] =
    await sql`INSERT INTO groups(name) VALUES ('Contractors') RETURNING id`;
  await sql`INSERT INTO group_members(group_id,user_id) VALUES(${g!.id},${user})`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
 (${direct},'user',${user}),(${group},'group',${g!.id}),(${direct},'agent_profile',${profile})`;
});
afterAll(async () => {
  await db.cleanup();
});
beforeEach(async () => {
  live = null;
  await db.sql`DELETE FROM role_entries WHERE role_id IN (${direct},${group})`;
  await db.sql`UPDATE users SET is_admin=false, disabled=false WHERE id=${user}`;
});
function rule(
  effect: "allow" | "deny",
  key: string | null = null,
  level = "use",
  role = direct,
  backend: string | null = "claude",
  hash: string | null = null,
) {
  const kind =
    backend === null
      ? "backend_root"
      : key === null
        ? "backend"
        : "backend_account";
  return db.sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect,account_identity_hash)
 VALUES(${role},${kind},${backend},${key},${level},${effect},${hash})`;
}
it("allows team and future accounts under all and all except", async () => {
  await rule("allow");
  expect((await person()).useScope("claude")).toEqual({ kind: "all" });
  await rule("deny", personal);
  const policy = await person();
  expect(policy.explain("claude", "use", team)).toMatchObject({
    allowed: true,
    deciding: { role_name: "Engineering" },
  });
  expect(allowsAccount(policy.useScope("claude"), "later")).toBe(true);
});
it("uses the nearest account deny", async () => {
  await rule("allow");
  await rule("deny", personal);
  const policy = await person();
  expect(policy.explain("claude", "use", personal)).toMatchObject({
    allowed: false,
    nearest: [{ account_key: personal }],
  });
  expect(policy.useScope("claude")).toEqual({
    kind: "all_except",
    deniedAccountIds: [personal],
  });
});
it("group deny beats direct root allow", async () => {
  await rule("allow", null, "use", direct, null);
  await rule("deny", personal, "use", group);
  const result = (await person()).explain("claude", "use", personal);
  expect(result).toMatchObject({
    allowed: false,
    deciding: { role_name: "Limited", group_name: "Contractors" },
  });
  expect(result.nearest).toHaveLength(2);
});
it.each(["claude"])(
  "ancestor deny on %s blocks a child and custom endpoint",
  async (backend) => {
    await rule("deny", null, "use", direct, backend);
    await rule("allow", team, "use", group);
    const policy = await person();
    expect(policy.explain("claude", "use", team).allowed).toBe(false);
    expect(policy.canUseCustomEndpoint()).toBe(false);
  },
);
it.each(["claude", null])("backend use on %s permits endpoints despite one account deny", async backend => {
  await rule("allow", null, "use", direct, backend);
  await rule("deny", team, "use", group);
  expect((await person()).canUseCustomEndpoint()).toBe(true);
});
it("ignores a stored root deny without granting anything", async () => {
  const rollback = new Error("Roll back legacy fixture");
  // Simulate a pre-041 row while keeping the current schema for every other test.
  await expect(db.sql.begin(async (sql) => {
    await sql`ALTER TABLE role_entries DROP CONSTRAINT role_entries_deny_folder_check`;
    await sql`INSERT INTO role_entries(role_id, resource_kind, level, effect)
      VALUES (${group}, 'backend_root', 'use', 'deny')`;
    const resolveLegacy = createBackendPermissionResolver(
      async () => sql as unknown as LivePostgresSql,
      async () => null,
    );
    const legacyPerson = () => resolveLegacy({ kind: "user", id: user });
    expect((await legacyPerson()).explain("claude", "use")).toMatchObject({
      allowed: false,
      deciding: null,
    });
    await sql`INSERT INTO role_entries(role_id, resource_kind, backend_id, level, effect)
      VALUES (${direct}, 'backend', 'claude', 'use', 'allow')`;
    expect((await legacyPerson()).useScope("claude")).toEqual({ kind: "all" });
    throw rollback;
  })).rejects.toBe(rollback);
});
it("carves out one account from setup", async () => {
  await rule("allow", null, "manage");
  await rule("deny", personal, "manage");
  const policy = await person();
  expect(policy.canSetUp("claude")).toBe(true);
  expect(policy.canSetUp("claude", personal)).toBe(false);
});
it("can set up a denied use account", async () => {
  await rule("allow", null, "manage");
  await rule("deny", personal);
  const policy = await person();
  expect(policy.canSetUp("claude", personal)).toBe(true);
  expect(policy.explain("claude", "use", personal).allowed).toBe(false);
});
it("admin ignores group deny but disabled and unknown users have no access", async () => {
  await rule("allow");
  await rule("deny", null, "use", group);
  expect((await person()).explain("claude", "use")).toMatchObject({
    allowed: false,
    deciding: { group_name: "Contractors" },
  });
  await db.sql`UPDATE users SET is_admin=true WHERE id=${user}`;
  expect((await person()).useScope("claude")).toEqual({ kind: "all" });
  await rule("allow", null, "manage");
  await db.sql`UPDATE users SET disabled=true WHERE id=${user}`;
  for (const p of [
    await person(),
    await resolve({ kind: "user", id: "unknown" }),
  ]) {
    expect(p.explain("claude", "use").allowed).toBe(false);
    expect(p.canSetUp("claude")).toBe(false);
    expect(p.canUseCustomEndpoint()).toBe(false);
  }
});
it("custom endpoint requires backend use and profiles use their own roles", async () => {
  expect((await person()).canUseCustomEndpoint()).toBe(false);
  await rule("allow", team);
  expect((await person()).canUseCustomEndpoint()).toBe(false);
  await rule("deny", team, "use", group);
  expect((await person()).canUseCustomEndpoint()).toBe(false);
  expect(
    (await resolve({ kind: "agent_profile", id: profile })).useScope("claude"),
  ).toEqual({ kind: "accounts", accountIds: [team] });
});
it("requires backend use from every participant on a custom endpoint", async () => {
  const { resolveAgentEffectivePermission } = await import("../src/session/agent_effective_permission.js");
  await rule("allow", team);
  await rule("allow", null, "use", group);
  await db.sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES('endpoint','tester',${user})`;
  expect((await person()).canUseCustomEndpoint()).toBe(true);
  const effective = await resolveAgentEffectivePermission(db.sql, "endpoint");
  expect((await effective.resolveAccountScopes(resolve)).claude).toEqual({kind:"accounts",accountIds:[team]});
  await rule("allow");
  expect((await effective.resolveAccountScopes(resolve)).claude).toEqual({kind:"all"});
});
it.each(["api-key", "signed_out", "unknown", "arbitrary"])("validates matching Codex label %s", async value => {
  const key = accountKey("codex", "local");
  live = value;
  await rule("allow", key, "use", direct, "codex", value);
  expect((await person()).explain("codex", "use", key).allowed).toBe(value === "api-key");
});

it("pins Codex grants to a known matching identity, never denies", async () => {
  const key = accountKey("codex", "local");
  expect(accountKey("claude", team.toUpperCase())).toBe(team);
  expect(accountKey("antigravity", "local")).toBe("node:local");
  await rule("allow", key, "use", direct, "codex", "oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  await rule("allow", key, "manage", direct, "codex", "");
  for (live of [null, "oauth:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]) {
    const policy = await person();
    expect(policy.explain("codex", "use", key).allowed).toBe(live === "oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(policy.canSetUp("codex", key)).toBe(false);
  }
  await rule("deny", key, "use", group, "codex");
  expect((await person()).explain("codex", "use", key).allowed).toBe(false);
});

it("explains direct and group rules independently for each action", async () => {
  await rule("allow");
  await rule("deny", personal, "use", group);
  await rule("allow", null, "manage");
  const policy = await person();
  const use = await policy.describe("claude", "use", personal);
  expect(use.allowed).toBe(false);
  expect(use.roles).toEqual(expect.arrayContaining([
    expect.objectContaining({ role_name: "Engineering", group_name: null, overridden: true }),
    expect.objectContaining({ role_name: "Limited", group_name: "Contractors", decided: true }),
  ]));
  const setup = await policy.describe("claude", "manage", personal);
  expect(setup.allowed).toBe(true);
  expect(setup.roles.find(r => r.role_name === "Limited")?.rule).toBeNull();
});
