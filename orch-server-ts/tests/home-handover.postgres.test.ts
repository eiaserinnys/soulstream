import Fastify from "fastify";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { saveInventory } from "../src/admin/handover.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { ensureHome } from "../src/folders/homes.js";
import { HandoverGate } from "../src/runtime/handover_gate.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { MainPas } from "../src/session/main_pas.js";
import { saveMultiUser } from "../src/settings/multi_user.js";

it.each(["given", "deleted", "kept"])(
  "settles a home once and preserves role access when %s",
  async (decision) => {
    const db = await openIsolatedPostgres({ max: 3 });
    const { sql } = db;
    const live = sql as unknown as LivePostgresSql;
    const app = Fastify();
    try {
      const people = await sql`INSERT INTO users(email,is_admin,display_name) VALUES
      ('ada@test',true,'Ada'),('old@test',false,'Old'),('new@test',false,'New'),
      ('sam@test',false,'Sam'),('jo@test',false,'Jo'),('lee@test',false,'Lee') RETURNING id`;
      const [admin, old, next, sam, jo, lee] = people.map((p) => String(p.id)) as [
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      await saveMultiUser(sql, "ada@test", true, 0);
      const quiet = { hydratePage: async () => {} };
      await ensureHome(live, "old@test", quiet);
      const [home] = await sql`SELECT id,parent_folder_id FROM folders WHERE home_user_id=${old}`;
      const id = String(home!.id);
      const to = decision === "given" ? next : admin;
      await sql`UPDATE folders SET created_by_user_id=${old} WHERE id=${id}`;
      await sql`INSERT INTO folders(id,name,parent_folder_id) VALUES ('child','Plans',${id}),('private','Private',${id})`;
      await sql`INSERT INTO cards(id,title,folder_id,position_key,created_by_user_id) VALUES ('work','Work','child','a',${old})`;
      await sql`INSERT INTO sessions(session_id,folder_id,created_by_user_id,agent_owner_user_id,pas_kind,metadata)
      VALUES ('pas',${id},${old},${old},'main','[{"type":"persistent_session","value":{"enabled":true}}]')`;
      const grant = async (user: string, folder: string | null) => {
        const [role] = await sql`INSERT INTO roles(name) VALUES (${"role-" + folder}) RETURNING id`;
        await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${user})`;
        await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
        VALUES (${role!.id},${folder ? "folder" : "folder_root"},${folder},'view')`;
        return role!.id;
      };
      await grant(sam, "child");
      const homeRole = await grant(jo, id);
      await grant(lee, null);
      await grant(lee, home!.parent_folder_id);
      await sql`UPDATE users SET disabled=true WHERE id=${old}`;
      await sql`INSERT INTO handovers(user_id,started_by,atom_state) VALUES (${old},${admin},'not_connected')`;
      await saveInventory(live, old);
      await saveInventory(live, old);
      const gate = new HandoverGate();
      const published: string[] = [];
      registerAgentOwnersRoutes(app, {
        roleSql: async () => live,
        currentEmail: (req) => (req.headers.member ? "sam@test" : "ada@test"),
        isAdminEmail: (email) => email === "ada@test",
        homeHandover: {
          gate,
          sync: {
            hydratePage: async (page) => {
              expect(await sql`SELECT decision FROM handover_items WHERE kind='home'`).toEqual([{ decision }]);
              published.push(page);
            },
          },
        },
      });
      const url = "/api/admin/handovers";
      const list = async () => (await app.inject({ url })).json().items;
      const [item, pas] = await list();
      expect(item.kind).toBe("home");
      expect(item.readers).toEqual(
        expect.arrayContaining([
          { name: "Sam", folders: ["Plans"] },
          { name: "Jo", folders: expect.arrayContaining(["Plans", "Private", "Home: Old"]) },
        ]),
      );
      expect(item.readers).toHaveLength(2);
      expect(pas.kind).toBe("persistent_session");
      const choose = (row = item, choice = decision, headers = {}, recipient = next) =>
        app.inject({
          method: "POST",
          url: url + "/decide",
          headers,
          payload: {
            item_id: row.id,
            revision: row.revision,
            decision: choice,
            ...(choice === "given" ? { owner_user_id: recipient } : {}),
          },
        });
      expect((await choose(item, decision, { member: "1" })).statusCode).toBe(403);
      expect((await choose(item, decision, { "x-soulstream-agent-session-id": "agent" })).statusCode).toBe(403);
      await sql`UPDATE folders SET version=version+1 WHERE id=${id}`;
      const waiting = choose(item).then((r) => r.statusCode);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(await Promise.race([waiting, Promise.resolve("waiting")])).toBe("waiting");
      gate.open();
      expect(await waiting).toBe(409);
      item.revision = (await list())[0].revision;
      expect(await sql`SELECT id FROM handover_items WHERE kind='home'`).toHaveLength(1);
      if (decision !== "kept") {
        await sql`CREATE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(414, 12); RAISE EXCEPTION 'audit failed'; END $$`;
        await sql`CREATE TRIGGER fail_audit BEFORE INSERT ON audit_entries FOR EACH ROW WHEN (NEW.item_kind='home') EXECUTE FUNCTION fail_audit()`;
        let response: Promise<{ body: string }> | undefined;
        await sql.begin(async (observer) => {
          const [lock] = await observer`SELECT pg_advisory_xact_lock(414, 12),pg_backend_pid() AS pid`;
          response = choose().then((result) => result);
          await expect
            .poll(
              async () =>
                (
                  await sql`SELECT 1 FROM pg_stat_activity
          WHERE ${lock!.pid}=ANY(pg_blocking_pids(pid))`
                ).length,
              { timeout: 3000 },
            )
            .toBeGreaterThan(0);
          expect(await observer`SELECT id FROM folders WHERE home_user_id=${old}`).toEqual([{ id }]);
          expect(await observer`SELECT id FROM folders WHERE home_user_id=${to}`).toHaveLength(0);
          expect(await observer`SELECT decision FROM handover_items WHERE kind='home'`).toEqual([
            { decision: null },
          ]);
          expect(published).toEqual([]);
        });
        const failure = (await response)!;
        expect(failure.body).toContain("audit failed");
        await sql`DROP TRIGGER fail_audit ON audit_entries`;
        expect(await sql`SELECT id FROM folders WHERE home_user_id=${to}`).toHaveLength(0);
        expect(await sql`SELECT pas_kind FROM sessions WHERE session_id='pas'`).toEqual([{ pas_kind: "main" }]);
        expect(await sql`SELECT decision FROM handover_items WHERE kind='home'`).toEqual([{ decision: null }]);
        {
          await ensureHome(live, "ada@test", quiet);
          const [target] = await sql`SELECT id FROM folders WHERE home_user_id=${admin}`;
          const role = await grant(sam, target!.id);
          const denied = await choose(item, decision, {}, admin);
          expect(denied.statusCode).toBe(422);
          expect(denied.json()).toMatchObject({ reason: "home_access", gained: ["Sam"] });
          // Jo can already see every folder. A stronger inherited grant must
          // still block the move even though the set of readers is identical.
          await sql`UPDATE role_assignments SET principal_id=${jo} WHERE role_id=${role}`;
          await sql`UPDATE role_entries SET level='manage' WHERE role_id=${role}`;
          const escalation = await choose(item, decision, {}, admin);
          expect(escalation.statusCode).toBe(422);
          expect(escalation.json()).toMatchObject({ reason: "home_access", gained: ["Jo"] });
          const unchanged = await readFolderPolicy(live, jo);
          for (const folder of [id, "child", "private"]) expect(unchanged.explain(folder).level).toBe("view");
          await sql`DELETE FROM role_entries WHERE role_id=${role}`;
          await sql`UPDATE role_entries SET level='use' WHERE role_id=${homeRole}`;
          expect((await choose()).statusCode).toBe(409);
          item.revision = (await list())[0].revision;
        }
        expect(published).toEqual([]);
        expect(await sql`SELECT id FROM folders WHERE home_user_id=${old}`).toEqual([{ id }]);
      }
      const attempts = await Promise.all([choose(), choose()]);
      expect(attempts.map((r) => r.statusCode).sort(), attempts.map((r) => r.body).join()).toEqual([204, 409]);
      expect(await sql`SELECT action,user_id FROM audit_entries WHERE item_kind='home' AND item_id=${id}`).toEqual(
        [{ action: "handover." + decision, user_id: admin }],
      );
      const [former] = await sql`SELECT * FROM folders WHERE id=${id}`;
      expect(former).toMatchObject({
        name: "Home: Old",
        created_by_user_id: old,
        archived: decision === "deleted",
      });
      expect(await sql`SELECT folder_id,created_by_user_id FROM cards WHERE id='work'`).toEqual([
        { folder_id: "child", created_by_user_id: old },
      ]);
      const main = new MainPas({ sql: live } as never);
      if (decision !== "kept") {
        expect(published).toContain(id);
        expect(await sql`SELECT archived FROM pages WHERE id=${id}`).toEqual([
          { archived: decision === "deleted" },
        ]);
        expect(former).toMatchObject({ kind: "normal", home_user_id: null });
        expect(await sql`SELECT id FROM folders WHERE home_user_id=${to}`).toEqual([
          { id: former!.parent_folder_id },
        ]);
        expect(await main.find(old)).toBeNull();
        for (const [user, expected] of [
          [sam, [false, true, false]],
          [jo, [true, true, true]],
          [lee, [false, false, false]],
          [next, Array(3).fill(decision === "given")],
          [old, [false, false, false]],
        ] as const) {
          const policy = await readFolderPolicy(live, user);
          expect([id, "child", "private"].map((f) => policy.allows(f, "view"))).toEqual(expected);
        }
        const assistant = (await list()).find((r: { kind: string }) => r.kind === "persistent_session");
        expect(assistant.still_theirs).toBe(true);
        if (decision === "given") expect((await choose(assistant, "given")).statusCode).toBe(204);
        expect(
          await sql`SELECT created_by_user_id,agent_owner_user_id,pas_kind FROM sessions WHERE session_id='pas'`,
        ).toEqual([
          { created_by_user_id: old, agent_owner_user_id: decision === "given" ? next : old, pas_kind: "extra" },
        ]);
      }
      await sql`UPDATE users SET disabled=false WHERE id=${old}`;
      await ensureHome(live, "old@test", quiet);
      const [fresh] = await sql`SELECT id FROM folders WHERE home_user_id=${old}`;
      if (decision === "kept") {
        expect(fresh!.id).toBe(id);
        expect(await main.find(old)).toBe("pas");
      } else {
        expect(fresh!.id).not.toBe(id);
        expect(await sql`SELECT id FROM folders WHERE parent_folder_id=${fresh!.id}`).toHaveLength(0);
        expect(await sql`SELECT session_id FROM sessions WHERE folder_id=${fresh!.id}`).toHaveLength(0);
        await sql`INSERT INTO sessions(session_id,folder_id,agent_owner_user_id,metadata)
        VALUES ('fresh',${fresh!.id},${old},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
        await main.register("fresh", old, fresh!.id);
        expect(await main.find(old)).toBe("fresh");
      }
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
  60000,
);
