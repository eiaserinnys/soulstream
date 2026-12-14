import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fixture } from "./p2_fixture.js";

it("preserves owners but takes current assignments and grants at cutover", async () => {
  const { sql, migrate, cleanup } = await fixture();
  try {
    await sql`insert into cards(id,folder_id,position_key,title,assignee_user_id)
      select k,'yes',k,k,'limited@test' from unnest(array['changed','cleared','unknown']) k`;
    await migrate();
    await sql.unsafe(
      readFileSync(
        new URL(
          "../../packages/db-schema/sql/migrations/021_directory.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await sql.unsafe(`
      update cards set assignee_user_id=case id when 'changed' then 'linked@test' when 'unknown' then 'missing@test' end;
      update sessions set metadata=null where session_id='object';
      insert into sessions(session_id,predecessor_session_id) values('late','array');
      insert into folders(id,name) values('late','Late');
      insert into cards(id,folder_id,position_key,title,assignee_user_id) values('late','late','a','Late','limited@test');
      insert into folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,actor_user_id)
        select kind,'late',kind,'late','create_'||kind,'user','linked@test' from unnest(array['folder','card']) kind;
      insert into markdown_documents(id,title) values('late','Late');
      insert into board_items(id,folder_id,item_id,item_type) values('late','late','late','markdown');
      insert into recurring_jobs(job_id,owner_email,execution_caller,name,prompt,schedule_expressions,timezone,node_id,agent_id,folder_id,created_idempotency_key,created_by,updated_by)
        values('late','linked@test','{}','Late','step','["0 0 * * *"]','UTC','local','a','yes','late','user','user');
      insert into webhook_subscriptions(id,owner_email,label,target_session_id,event_types,url,signing_secret)
        values(gen_random_uuid(),'linked@test','late','late','{session.reply}','https://example.test','test');
      insert into external_agents(id,name,owner_email) values(gen_random_uuid(),'late','linked@test');
      insert into external_access_grants(id,kind,owner_email,label,target_session_id,auth_mode,key_hash)
        values(gen_random_uuid(),'link','linked@test','late','late','key',repeat('a',64));
      insert into roles(name) values('custom');
      insert into groups(name) values('Directory team');
      insert into directory_group_mappings(source_kind,issuer,external_group,group_id)
        select 'ldap','test','Team',id from groups where name='Directory team';
      insert into directory_matches(user_id,mapping_id)
        select u.id,m.id from users u cross join directory_group_mappings m where u.email='limited@test';
      insert into role_assignments(role_id,principal_kind,principal_id)
        select r.id,'user',u.id from roles r,users u where r.name='custom' and u.email='limited@test';
      update users set allowed_folder_ids='{yes,late}' where email='limited@test';
      update users set is_admin=true where email='linked@test';
      update users set is_admin=false,allowed_folder_ids='{yes}' where email='renamed@test';
    `);
    const migration = readFileSync(
      new URL(
        "../../packages/db-schema/sql/migrations/022_role_cutover.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await sql.begin((tx) => tx.unsafe(migration));
    expect(
      await sql`select g.name from directory_matches d join directory_group_mappings m on m.id=d.mapping_id join groups g on g.id=m.group_id`,
    ).toEqual([{ name: "Directory team" }]);
    expect(
      await sql`select c.id,u.email from cards c left join users u on u.id=c.assignee_user_id where c.id!='card' order by c.id`,
    ).toEqual([
      { id: "changed", email: "linked@test" },
      { id: "cleared", email: null },
      { id: "late", email: "limited@test" },
      { id: "unknown", email: null },
    ]);
    for (const [table, key, email] of [
      ["sessions", "session_id", "limited@test"],
      ["folders", "id", "linked@test"],
      ["cards", "id", "linked@test"],
      ["board_items", "id", "admin@test"],
      ["markdown_documents", "id", "admin@test"],
    ] as const) {
      expect(
        await sql`select email from ${sql(table)} t join users u on u.id=t.created_by_user_id where t.${sql(key)}='late'`,
      ).toEqual([{ email }]);
    }
    expect(
      await sql`select email from sessions join users on created_by_user_id=id where session_id='object'`,
    ).toEqual([{ email: "linked@test" }]);
    for (const table of [
      "recurring_jobs",
      "webhook_subscriptions",
      "external_agents",
      "external_access_grants",
    ]) {
      expect(
        await sql`select email from ${sql(table)} t join users u on u.id=t.owner_user_id where t.owner_email='linked@test'`,
      ).toEqual([{ email: "linked@test" }]);
    }
    expect(
      await sql`select email,coalesce(system_key,resource_id,r.name) as grant from users u join role_assignments a on principal_id=u.id join roles r on r.id=a.role_id left join role_entries e on e.role_id=r.id order by 1,2`,
    ).toEqual([
      { email: "admin@test", grant: "admin" },
      { email: "limited@test", grant: "custom" },
      { email: "limited@test", grant: "late" },
      { email: "limited@test", grant: "yes" },
      { email: "linked@test", grant: "admin" },
      { email: "renamed@test", grant: "yes" },
    ]);
  } finally {
    await cleanup();
  }
}, 60000);
