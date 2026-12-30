import { readFileSync } from "node:fs";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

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

it("seeds only Claude use on fresh installs and upgrades and keeps resource constraints", async () => {
  const {
    sql,
    cleanup,
    schema: fresh,
  } = await openIsolatedPostgres({ max: 1 });
  const upgrade = "upgrade_" + fresh;
  try {
    async function checkSeeds() {
      const roles = await sql`SELECT id, system_key FROM roles`;
      expect(roles.map((r) => r.system_key)).toEqual(
        expect.arrayContaining([
          "admin",
          "default_users",
          "existing_profile_access",
        ]),
      );
      for (const role of roles) {
        expect(
          await sql`SELECT resource_kind,backend_id,effect,level FROM role_entries
          WHERE role_id=${role.id} AND resource_kind LIKE 'backend%'`,
        ).toEqual(
          role.system_key === "admin"
            ? []
            : [
                {
                  resource_kind: "backend",
                  backend_id: "claude",
                  effect: "allow",
                  level: "use",
                },
              ],
        );
      }
    }
    await checkSeeds();
    const schema = readFileSync(
      new URL("../../packages/db-schema/sql/schema.sql", import.meta.url),
      "utf8",
    );
    await sql`CREATE SCHEMA ${sql(upgrade)}`;
    await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path TO ${tx(upgrade)}`;
      await tx.unsafe(
        schema.split("-- Backend permissions are independent")[0]!,
      );
      await tx`INSERT INTO roles(name) VALUES ('Migrated folders'),('Custom')`;
      await tx.unsafe(
        readFileSync(
          new URL(
            "../../packages/db-schema/sql/migrations/038_backend_permissions.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
    });
    await sql`SET search_path TO ${sql(upgrade)}`;
    await checkSeeds();
    const [role] = await sql`SELECT id FROM roles WHERE name='Custom'`;
    const add = (
      kind: string,
      backend: string | null,
      key: string | null,
      level: string | null = "use",
      effect = "allow",
      hash: string | null = null,
    ) =>
      sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect,account_identity_hash)
      VALUES(${role!.id},${kind},${backend},${key},${level},${effect},${hash})`;
    for (const invalid of [
      add("backend_root", "claude", null),
      add("backend", null, null),
      add("backend", "codex", "node:x"),
      add("backend_account", "codex", null),
      add("backend_account", null, "node:x"),
      add("backend_account", "codex", "node:x", "use", "deny", "identity"),
      add("folder_root", null, null, null, "deny"),
      add("agent_profile_root", null, null, null, "deny"),
      add("folder", null, null),
      add("agent_profile", null, null),
      add("agent_profile_root", "codex", null),
    ])
      await expect(invalid).rejects.toMatchObject({ code: "23514" });
    for (const [kind, backend, key] of [
      ["backend_root", null, null],
      ["backend", "codex", null],
      ["backend_account", "codex", "node:x"],
    ] as const) {
      for (const level of ["view", "edit", "none", null])
        await expect(add(kind, backend, key, level)).rejects.toMatchObject({
          code: "23514",
        });
      await add(kind, backend, key);
      await add(kind, backend, key, "manage", "deny");
      await expect(
        add(kind, backend, key, "use", "deny"),
      ).rejects.toMatchObject({ code: "23505" });
    }
    const migration = readFileSync(new URL("../../packages/db-schema/sql/migrations/041_backend_root_allow_only.sql", import.meta.url), "utf8");
    const remaining = await sql`SELECT * FROM role_entries WHERE NOT (resource_kind='backend_root' AND effect='deny') ORDER BY id`;
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    expect(await sql`SELECT * FROM role_entries ORDER BY id`).toEqual(remaining);
    await expect(add("backend_root",null,null,"manage","deny")).rejects.toMatchObject({code:"23514"});
  } finally {
    try {
      await sql`DROP SCHEMA IF EXISTS ${sql(upgrade)} CASCADE`;
    } finally {
      await cleanup();
    }
  }
});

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

it("preserves existing role entries and only allows view on delegated Settings pages", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const migration = (name: string) => readFileSync(
      new URL("../../packages/db-schema/sql/migrations/" + name, import.meta.url), "utf8",
    );
    const constraints = () => sql`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'role_entries'::regclass ORDER BY conname`;
    const fresh = await constraints();
    await sql`ALTER TABLE role_entries DROP COLUMN settings_id`;
    await sql.unsafe(migration("038_backend_permissions.sql"));
    await sql.unsafe(migration("041_backend_root_allow_only.sql"));
    const before = await sql`SELECT * FROM role_entries ORDER BY id`;
    expect(before.length).toBeGreaterThan(0);
    await sql.unsafe(migration("048_settings_page_grants.sql"));
    await sql.unsafe(migration("058_agent_teams.sql"));
    await sql.unsafe(migration("069_usage_payer_attribution.sql"));
    expect(await constraints()).toEqual(fresh);
    expect(await sql`SELECT * FROM role_entries ORDER BY id`).toEqual(
      before.map(row => ({ ...row, settings_id: null })),
    );

    const [role] = await sql`INSERT INTO roles(name) VALUES ('Auditors') RETURNING id`;
    const grant = (page: string | null, level: string | null = "view", effect = "allow", kind = "settings_tab") =>
      sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,level,effect)
          VALUES (${role!.id},${kind},${page},${level},${effect})`;
    for (const page of ["users", "mcp", "unknown", null]) {
      await expect(grant(page)).rejects.toMatchObject({ code: "23514" });
    }
    for (const level of ["manage", "edit", "use", "none", null]) {
      await expect(grant("audit_log", level)).rejects.toMatchObject({ code: "23514" });
    }
    for (const level of ["view", null]) {
      await expect(grant("audit_log", level, "deny")).rejects.toMatchObject({ code: "23514" });
    }
    for (const kind of ["settings_group", "settings_root", "folder_root"]) {
      await expect(grant("audit_log", "view", "allow", kind)).rejects.toMatchObject({ code: "23514" });
    }
    for (const page of ["audit_log", "contradictions", "access_explain", "card_dispatch",
      "summaries", "node_placement", "session_review"]) {
      await grant(page);
    }
    await expect(grant("audit_log")).rejects.toMatchObject({ code: "23505" });
  } finally {
    await cleanup();
  }
});

it("preserves role entries when reapplying schema.sql with a Settings grant", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [role] = await sql`SELECT id FROM roles WHERE system_key = 'default_users'`;
    await sql`INSERT INTO role_entries(role_id, resource_kind, settings_id, level)
              VALUES (${role!.id}, 'settings_tab', 'audit_log', 'view')`;
    const before = await sql`SELECT * FROM role_entries ORDER BY id`;
    const schema = readFileSync(
      new URL("../../packages/db-schema/sql/schema.sql", import.meta.url),
      "utf8",
    );
    await sql.unsafe(schema);
    expect(await sql`SELECT * FROM role_entries ORDER BY id`).toEqual(before);
  } finally {
    await cleanup();
  }
});

it("preserves agents and jobs across the handover upgrade and protects their makers", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/049_handovers.sql", import.meta.url), "utf8",
    );
    // Return the fresh schema to 048 before inserting legacy rows.
    await sql`DROP TABLE handover_items, handovers`;
    await sql`ALTER TABLE agent_profiles DROP COLUMN created_by_user_id`;
    await sql`ALTER TABLE recurring_jobs DROP COLUMN created_by_user_id`;
    const [owner, maker] = await sql`INSERT INTO users(email)
      VALUES ('owner@handover.test'), ('maker@handover.test') RETURNING id`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('old-agent','Old agent',${owner!.id})`;
    await sql`INSERT INTO recurring_jobs(job_id,owner_email,execution_caller,name,prompt,
      schedule_expressions,timezone,node_id,agent_id,folder_id,created_idempotency_key,
      created_by,updated_by,owner_user_id)
      VALUES ('old-job','owner@handover.test','{}','Job','step','["0 0 * * *"]',
        'UTC','local','old-agent','yes','key','user','user',${owner!.id})`;
    const tables = ["agent_profiles", "recurring_jobs"];
    const before = await Promise.all(tables.map(table => sql`SELECT * FROM ${sql(table)} ORDER BY 1`));
    for (let pass = 0; pass < 2; pass++) {
      await sql.unsafe(migration);
      for (const [i, table] of tables.entries()) {
        expect(await sql`SELECT * FROM ${sql(table)} ORDER BY 1`).toEqual(
          before[i]!.map(row => ({ ...row, created_by_user_id: null })),
        );
      }
      expect(await sql`SELECT * FROM handovers`).toHaveLength(0);
      expect(await sql`SELECT * FROM handover_items`).toHaveLength(0);
    }
    for (const table of tables) {
      await sql`UPDATE ${sql(table)} SET created_by_user_id=${maker!.id} WHERE owner_user_id=${owner!.id}`;
      await expect(sql`DELETE FROM users WHERE id=${maker!.id}`).rejects.toMatchObject({ code: "23503" });
      await sql`UPDATE ${sql(table)} SET created_by_user_id=NULL`;
    }
  } finally {
    await cleanup();
  }
});

it("allows one open departure and keeps item decisions consistent", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [user] = await sql`INSERT INTO users(email) VALUES ('leaver@test') RETURNING id`;
    const start = () => sql`INSERT INTO handovers(user_id,atom_state)
      VALUES (${user!.id},'waiting') RETURNING id`;
    await start();
    await expect(start()).rejects.toMatchObject({ code: "23505" });
    await sql`UPDATE handovers SET ended_at=now()`;
    const [current] = await start();
    const add = (kind: string) => sql`INSERT INTO handover_items(handover_id,kind,item_id,title,place)
      VALUES (${current!.id},${kind},'a','Agent','Home')`;
    await add("agent_profile");
    await expect(add("agent_profile")).rejects.toMatchObject({ code: "23505" });
    await expect(add("unknown")).rejects.toMatchObject({ code: "23514" });
    for (const invalid of [
      sql`UPDATE handover_items SET decision='unknown', decided_at=now()`,
      sql`UPDATE handover_items SET decision='kept'`,
      sql`UPDATE handover_items SET decided_at=now()`,
      sql`UPDATE handover_items SET given_to_user_id=${user!.id}`,
      sql`UPDATE handover_items SET decision='deleted', decided_at=now(), given_to_user_id=${user!.id}`,
    ]) {
      await expect(invalid).rejects.toMatchObject({ code: "23514" });
    }
    await sql`UPDATE handover_items SET decision='given', decided_at=now(), given_to_user_id=${user!.id}`;
    await sql`DELETE FROM handovers WHERE id=${current!.id}`;
    expect(await sql`SELECT * FROM handover_items`).toHaveLength(0);
    await sql`DELETE FROM users WHERE id=${user!.id}`;
    expect(await sql`SELECT * FROM handovers`).toHaveLength(0);
  } finally {
    await cleanup();
  }
});

it("adds the page folder index after the handover migration", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    await sql`DROP INDEX idx_pages_folder_id`;
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/050_pages_folder.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    expect(await sql`SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'pages' AND indexname = 'idx_pages_folder_id'`)
      .toEqual([{ indexname: "idx_pages_folder_id" }]);
    expect(await sql`SELECT id FROM handovers`).toEqual([]);
  } finally {
    await cleanup();
  }
});

it("preserves ordinary and persistent sessions across two PAS kind upgrades", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    await sql`ALTER TABLE sessions DROP COLUMN IF EXISTS pas_kind`;
    const [owner] = await sql`INSERT INTO users (email) VALUES ('pas@test') RETURNING id`;
    await sql`INSERT INTO sessions (session_id, agent_id, agent_owner_user_id, metadata) VALUES
      ('ordinary', 'worker', NULL, '[]'),
      ('owned', 'worker', ${owner!.id}, '[{"type":"persistent_session","value":{"enabled":true}}]'),
      ('unowned', 'worker', NULL, '[{"type":"persistent_session","value":{"enabled":true}}]')`;
    const rows = () => sql`SELECT * FROM sessions ORDER BY session_id`;
    const before = await rows();
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/051_pas_kind.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    expect(await rows()).toEqual(before.map(row => ({ ...row, pas_kind: null })));
  } finally {
    await cleanup();
  }
});

it("allows one main per owner, multiple extras and ownerless team assistants", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [a, b] = await sql`INSERT INTO users (email) VALUES ('a@pas.test'), ('b@pas.test') RETURNING id`;
    const insert = (id: string, kind: string, owner: string | null) =>
      sql`INSERT INTO sessions (session_id, agent_id, pas_kind, agent_owner_user_id)
          VALUES (${id}, 'worker', ${kind}, ${owner})`;
    await insert("first", "main", a!.id);
    await insert("second", "main", b!.id);
    await insert("extra1", "extra", a!.id);
    await insert("extra2", "extra", a!.id);
    await insert("team1", "team", null);
    await insert("team2", "team", null);
    await expect(insert("duplicate", "main", a!.id)).rejects.toMatchObject({ code: "23505" });
    await expect(insert("unknown", "other", a!.id)).rejects.toMatchObject({ code: "23514" });
    await expect(insert("owned", "team", a!.id)).rejects.toMatchObject({ code: "23514" });
    await expect(insert("missing1", "main", null)).rejects.toMatchObject({ code: "23514" });
    await expect(insert("missing2", "extra", null)).rejects.toMatchObject({ code: "23514" });
  } finally {
    await cleanup();
  }
});

it("indexes multilingual text on upgrade without changing rows or blocking long writes", async () => {
  const { sql, cleanup } = await openIsolatedPostgres({ max: 1 });
  try {
    const matches = () => sql`
      SELECT text_search_terms(sample) @> text_search_terms(query) AS found
      FROM (VALUES ('우리팀지식을','지식'), ('지식은','지식'), ('지혜와 식사','지식'),
                   ('私の知識です','知識'), ('我的知识库','知识'), ('Handover','hAnDoVeR')) samples(sample,query)`;
    const expected = [true, true, false, true, true, true].map(found => ({ found }));
    expect(await matches()).toEqual(expected);
    await sql`DROP FUNCTION text_search_terms(text) CASCADE`;
    await sql`INSERT INTO users(email) VALUES ('author@test')`;
    await sql`INSERT INTO markdown_documents(id,title,body,created_by_user_id)
      SELECT 'd','Handover','우리팀지식을',id FROM users LIMIT 1`;
    await sql`INSERT INTO pages(id,title) VALUES ('p','Page')`;
    await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES ('b','p','1','지식은')`;
    const rows = () => sql`SELECT to_jsonb(d) AS doc, to_jsonb(b) AS block FROM markdown_documents d CROSS JOIN blocks b`;
    const before = await rows();
    expect(before).toHaveLength(1);
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/052_text_search.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    expect(await rows()).toEqual(before);
    expect(await matches()).toEqual(expected);
    await sql`SET enable_seqscan = off`;
    expect(JSON.stringify(await sql`EXPLAIN SELECT id FROM markdown_documents
      WHERE text_search_terms(title || ' ' || body) COLLATE "C" @> text_search_terms('지식')`)).toContain("markdown_documents_terms_idx");
    expect(JSON.stringify(await sql`EXPLAIN SELECT id FROM blocks
      WHERE text_search_terms(text_plain) COLLATE "C" @> text_search_terms('지식')`)).toContain("blocks_terms_idx");
    await sql`INSERT INTO markdown_documents(id,title,body,created_by_user_id)
      SELECT 'long','Test',repeat('a',190000),id FROM users LIMIT 1`;
    await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES ('long','p','2',repeat('a',190000))`;
    expect(await sql`UPDATE markdown_documents SET body=repeat('b',190000) WHERE id='long' RETURNING length(body) AS n`).toEqual([{ n: 190000 }]);
    expect(await sql`UPDATE blocks SET text_plain=repeat('b',190000) WHERE id='long' RETURNING length(text_plain) AS n`).toEqual([{ n: 190000 }]);
    expect(await sql`SELECT text_search_terms(repeat('a',1024) || ' ' || repeat('b',1025)) AS terms`).toEqual([{ terms: ["a".repeat(1024)] }]);
    expect(await sql`SELECT text_search_terms('ㄱ，ㄴ。日本、한국…alpha—beta') AS terms`).toEqual([
      { terms: ["alpha", "beta", "ᄀ", "ᄂ", "日本", "한국"] },
    ]);
    const missedTerms = await sql`
      SELECT sample, query
      FROM (VALUES
        ('API→DB 연동', 'DB'), ('dev·prod 배포', 'prod'),
        ('«Handover» notes', 'Handover'), ('•Checklist', 'Checklist'),
        ('1920×1080', '1080'), ('✅Done', 'Done'), ('Deploy🚀Now', 'Now'),
        ('¿Ready', 'Ready'), ('€42', '42'), ('★Pinned', 'Pinned'),
        ('Handover。', 'Handover'), ('“Handover”', 'Handover')
      ) AS examples(sample, query)
      WHERE NOT (text_search_terms(sample) COLLATE "C" @> text_search_terms(query))
    `;
    expect(missedTerms).toEqual([]);
    const cjkBody = (start: number) => Array.from({ length: 10000 }, (_, i) =>
      String.fromCodePoint(0x4e00 + start + i) + "한글日本知识"
    ).join("");
    const initial = cjkBody(0);
    const updated = cjkBody(10000);
    expect(await sql`SELECT cardinality(text_search_terms(${initial})) > 10000 AS many`).toEqual([{ many: true }]);
    await sql`INSERT INTO markdown_documents(id,title,body,created_by_user_id)
      SELECT 'cjk','Test',${initial},id FROM users LIMIT 1`;
    await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES ('cjk','p','3',${initial})`;
    const indexedRows = (query: string) => sql`
      SELECT 'block' AS source FROM blocks
      WHERE id='cjk' AND text_search_terms(text_plain) COLLATE "C" @> text_search_terms(${query})
      UNION ALL
      SELECT 'document' AS source FROM markdown_documents
      WHERE id='cjk' AND text_search_terms(title || ' ' || body) COLLATE "C" @> text_search_terms(${query})`;
    const sources = [{ source: "block" }, { source: "document" }];
    expect(await indexedRows(initial.slice(0, 2))).toEqual(sources);
    await sql`UPDATE markdown_documents SET body=${updated} WHERE id='cjk'`;
    await sql`UPDATE blocks SET text_plain=${updated} WHERE id='cjk'`;
    expect(await indexedRows(initial.slice(0, 2))).toEqual([]);
    expect(await indexedRows(updated.slice(0, 2))).toEqual(sources);
  } finally {
    await cleanup();
  }
}, 60000);

it("keeps person keys independent of the Atom connection across upgrades", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    await sql`DROP TABLE IF EXISTS atom_person_keys`;
    const [a, b] = await sql`INSERT INTO users(email) VALUES ('a@keys.test'), ('b@keys.test') RETURNING id`;
    await sql`INSERT INTO atom_connection(admin_key, server_url) VALUES ('fixture', 'https://atom.test')`;
    await sql`INSERT INTO mcp_profiles(id) VALUES ('fixture')`;
    await sql`INSERT INTO atom_profile_keys(profile_id, user_id, atom_key_id)
      VALUES ('fixture', ${a!.id}, gen_random_uuid())`;
    const existing = () => sql`SELECT to_jsonb(u) AS person, to_jsonb(c) AS connection, to_jsonb(k) AS profile_key
      FROM users u CROSS JOIN atom_connection c CROSS JOIN atom_profile_keys k ORDER BY u.id, k.profile_id`;
    const before = await existing();
    expect(before.length).toBeGreaterThanOrEqual(2);
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/054_atom_person_keys.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    expect(await existing()).toEqual(before);
    expect(await sql`SELECT * FROM atom_person_keys`).toEqual([]);

    const reserve = (id: string) => sql`INSERT INTO atom_person_keys(user_id, server_url, atom_person_id)
      VALUES (${id}, 'https://atom.test', gen_random_uuid()) RETURNING *`;
    const [first] = await reserve(a!.id);
    expect(first).toMatchObject({
      atom_agent_id: expect.stringMatching(/^soulstream-person-.+/),
      atom_key_id: null, secret: null, turned_off_at: null, admin_off_at: null,
    });
    await expect(reserve(a!.id)).rejects.toMatchObject({ code: "23505" });
    await expect(sql`UPDATE atom_person_keys SET secret = 'fixture'`).rejects.toMatchObject({ code: "23514" });
    await expect(sql`UPDATE atom_person_keys SET admin_off_at = now()`).rejects.toMatchObject({ code: "23514" });
    await reserve(b!.id);
    await expect(sql`UPDATE atom_person_keys SET atom_agent_id = ${first!.atom_agent_id}
      WHERE user_id = ${b!.id}`).rejects.toMatchObject({ code: "23505" });
    const [key] = await sql`UPDATE atom_person_keys SET atom_key_id = gen_random_uuid(), secret = 'fixture'
      WHERE user_id = ${a!.id} RETURNING atom_key_id`;
    await expect(sql`UPDATE atom_person_keys SET atom_key_id = ${key!.atom_key_id}
      WHERE user_id = ${b!.id}`).rejects.toMatchObject({ code: "23505" });

    const flags = () => sql`SELECT turned_off_at IS NOT NULL AS local, admin_off_at IS NOT NULL AS admin
      FROM atom_person_keys WHERE user_id = ${a!.id}`;
    await sql`UPDATE atom_person_keys SET turned_off_at = now() WHERE user_id = ${a!.id}`;
    expect(await flags()).toEqual([{ local: true, admin: false }]);
    await sql`UPDATE atom_person_keys SET admin_off_at = now() WHERE user_id = ${a!.id}`;
    expect(await flags()).toEqual([{ local: true, admin: true }]);
    await sql`UPDATE atom_person_keys SET turned_off_at = NULL WHERE user_id = ${a!.id}`;
    expect(await flags()).toEqual([{ local: false, admin: true }]);
    await sql`DELETE FROM atom_connection`;
    expect(await flags()).toEqual([{ local: false, admin: true }]);
    await sql`DELETE FROM users WHERE id = ${a!.id}`;
    expect(await sql`SELECT user_id FROM atom_person_keys`).toEqual([{ user_id: b!.id }]);
  } finally {
    await cleanup();
  }
}, 60000);

it("adds independent folder stars without copying or changing shared stars", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const definition = () => sql`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'person_starred_folders'
      ORDER BY ordinal_position`;
    const fresh = await definition();
    expect(fresh).toHaveLength(4);
    await sql`DROP TABLE person_starred_folders`;
    const [a, b] = await sql`INSERT INTO users(email) VALUES ('a@stars.test'), ('b@stars.test') RETURNING id`;
    await sql`INSERT INTO pages(id, title, metadata) VALUES
      ('p1', 'One', '{"starred":true}'), ('p2', 'Two', '{"starred":true}')`;
    await sql`INSERT INTO folders(id, name, project_page_id, created_by_user_id) VALUES
      ('f1', 'One', 'p1', ${b!.id}), ('f2', 'Two', 'p2', ${b!.id})`;
    await sql`INSERT INTO planner_starred_page_order VALUES ('p1', 9), ('p2', 2)`;
    const shared = () => sql`SELECT page_id, position, metadata FROM planner_starred_page_order
      JOIN pages ON pages.id = page_id ORDER BY position`;
    const before = await shared();
    await sql.unsafe(readFileSync(
      new URL("../../packages/db-schema/sql/migrations/055_person_starred_folders.sql", import.meta.url), "utf8",
    ));
    expect(await definition()).toEqual(fresh);
    expect(await shared()).toEqual(before);
    const stars = () => sql`SELECT user_id, folder_id, position::int FROM person_starred_folders
      ORDER BY position, folder_id`;
    expect(await stars()).toEqual([]);
    const star = (user: string, folder: string, position: number) => sql`
      INSERT INTO person_starred_folders(user_id, folder_id, position) VALUES (${user}, ${folder}, ${position})`;
    await star(a!.id, "f1", 0);
    await star(b!.id, "f1", 2);
    await expect(star(a!.id, "f1", 3)).rejects.toMatchObject({ code: "23505" });
    await expect(star(b!.id, "f2", -1)).rejects.toMatchObject({ code: "23514" });
    await star(b!.id, "f2", 1);
    const remaining = [
      { user_id: b!.id, folder_id: "f2", position: 1 },
      { user_id: b!.id, folder_id: "f1", position: 2 },
    ];
    expect(await stars()).toEqual([{ user_id: a!.id, folder_id: "f1", position: 0 }, ...remaining]);
    await sql`DELETE FROM users WHERE id = ${a!.id}`;
    expect(await stars()).toEqual(remaining);
    await sql`DELETE FROM folders WHERE id = 'f1'`;
    expect(await stars()).toEqual([remaining[0]]);
  } finally {
    await cleanup();
  }
}, 60000);

it("adds empty skill branches without changing people, Atom keys or folder mappings", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const columns = () => sql`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'atom_skill_branches'
      ORDER BY ordinal_position`;
    const fresh = await columns();
    expect(fresh).toHaveLength(3);
    await sql`DROP TABLE atom_skill_branches`;
    const [person, creator] = await sql`INSERT INTO users(email)
      VALUES ('owner@skills.test'), ('creator@skills.test') RETURNING id`;
    const id = person!.id;
    await sql`INSERT INTO atom_person_keys(user_id, server_url, atom_person_id, atom_key_id, secret)
      VALUES (${id}, 'https://atom.test', gen_random_uuid(), gen_random_uuid(), 'fixture')`;
    await sql`INSERT INTO pages(id, title) VALUES ('p1', 'Skills')`;
    await sql`INSERT INTO folders(id, name, project_page_id, created_by_user_id)
      VALUES ('f1', 'Skills', 'p1', ${creator!.id})`;
    await sql`INSERT INTO atom_branch_mappings(atom_node_id, folder_id, atom_node_title)
      VALUES (gen_random_uuid(), 'f1', 'Skills')`;
    const existing = () => sql`
      SELECT to_jsonb(u) AS person, to_jsonb(k) AS key, to_jsonb(m) AS mapping
      FROM users u JOIN atom_person_keys k ON k.user_id = u.id
      CROSS JOIN atom_branch_mappings m WHERE u.id = ${id} AND m.folder_id = 'f1'`;
    const before = await existing();
    expect(before).toHaveLength(1);
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/057_atom_skill_branches.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    expect(await existing()).toEqual(before);
    expect(await columns()).toEqual(fresh);
    const branches = () => sql`SELECT * FROM atom_skill_branches ORDER BY atom_node_id`;
    expect(await branches()).toEqual([]);
    await sql`INSERT INTO atom_skill_branches(atom_node_id, user_id)
      VALUES (gen_random_uuid(), ${id}), (gen_random_uuid(), ${id}), (gen_random_uuid(), NULL)`;
    const rows = await branches();
    expect(rows).toHaveLength(3);
    await expect(sql`INSERT INTO atom_skill_branches(atom_node_id)
      VALUES (${rows[0]!.atom_node_id})`).rejects.toMatchObject({ code: "23505" });
    await expect(sql`DELETE FROM users WHERE id = ${id}`).rejects.toMatchObject({
      code: "23503", table_name: "atom_skill_branches",
    });
    await sql.unsafe(migration);
    expect(await branches()).toEqual(rows);
    await sql.unsafe(readFileSync(new URL("../../packages/db-schema/sql/schema.sql", import.meta.url), "utf8"));
    expect(await branches()).toEqual(rows);
  } finally {
    await cleanup();
  }
}, 60000);

it("upgrades existing grants and handovers to empty agent teams and preserves teams on replay", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const apply = (path: string) => sql.unsafe(readFileSync(
      new URL("../../packages/db-schema/sql/" + path, import.meta.url), "utf8",
    ));
    const tables = ["agent_teams", "agent_team_members", "role_entries", "handover_items"];
    const shape = async () => ({
      columns: await sql`SELECT table_name, column_name, data_type, is_nullable, column_default
        FROM information_schema.columns WHERE table_schema = current_schema()
        AND table_name IN ${sql(tables)} ORDER BY table_name, column_name`,
      constraints: await sql`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid IN ('agent_teams'::regclass, 'agent_team_members'::regclass,
          'role_entries'::regclass, 'handover_items'::regclass) ORDER BY conname`,
    });
    const fresh = await shape();
    await sql`ALTER TABLE role_entries DROP COLUMN agent_team_id`;
    await sql`DROP TABLE agent_team_members, agent_teams, handover_items`;
    await apply("migrations/048_settings_page_grants.sql");
    await apply("migrations/049_handovers.sql");
    const [user] = await sql`INSERT INTO users(email) VALUES ('team@test') RETURNING id`;
    await sql`INSERT INTO agent_profiles(agent_id,name) VALUES ('helper','Helper')`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Team readers') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,level)
      VALUES (${role!.id},'settings_tab','audit_log','view')`;
    await sql`INSERT INTO folders(id,name) VALUES ('team-folder','Team folder')`;
    const [category] = await sql`INSERT INTO categories(kind,name)
      VALUES ('agent_profile','Helpers') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,level,resource_id,category_id,
      agent_profile_id,backend_id,account_key) VALUES
      (${role!.id},'folder_root','view',null,null,null,null,null),
      (${role!.id},'folder','edit','team-folder',null,null,null,null),
      (${role!.id},'agent_profile_root','use',null,null,null,null,null),
      (${role!.id},'agent_category','view',null,${category!.id},null,null,null),
      (${role!.id},'agent_profile','use',null,null,'helper',null,null),
      (${role!.id},'backend_root','use',null,null,null,null,null),
      (${role!.id},'backend','use',null,null,null,'claude',null),
      (${role!.id},'backend_account','use',null,null,null,'codex','node:x')`;
    const [handover] = await sql`INSERT INTO handovers(user_id,atom_state)
      VALUES (${user!.id},'no_account') RETURNING id`;
    await sql`INSERT INTO handover_items(handover_id,kind,item_id,title)
      VALUES (${handover!.id},'agent_profile','helper','Helper')`;
    const rows = async () => ({
      people: await sql`SELECT * FROM users ORDER BY id`,
      agents: await sql`SELECT * FROM agent_profiles ORDER BY agent_id`,
      grants: await sql`SELECT * FROM role_entries ORDER BY id`,
      items: await sql`SELECT * FROM handover_items ORDER BY id`,
    });
    const before = await rows();
    await apply("migrations/058_agent_teams.sql");
    await apply("migrations/069_usage_payer_attribution.sql");
    expect(await shape()).toEqual(fresh);
    expect(await rows()).toEqual({
      ...before, grants: before.grants.map(row => ({ ...row, agent_team_id: null })),
    });
    expect(await sql`SELECT * FROM agent_teams`).toHaveLength(0);
    expect(await sql`SELECT * FROM agent_team_members`).toHaveLength(0);

    const [team] = await sql`INSERT INTO agent_teams(name,created_by_user_id)
      VALUES ('Helpers',${user!.id}) RETURNING *`;
    const [member] = await sql`INSERT INTO agent_team_members(team_id,agent_id,position)
      VALUES (${team!.id},'helper',0) RETURNING *`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,agent_team_id,level)
      VALUES (${role!.id},'agent_team',${team!.id},'view')`;
    await sql`INSERT INTO handover_items(handover_id,kind,item_id,title)
      VALUES (${handover!.id},'agent_team',${team!.id},'Helpers')`;
    const populated = await rows();
    await apply("schema.sql");
    expect(await rows()).toEqual(populated);
    expect(await sql`SELECT * FROM agent_teams`).toEqual([team]);
    expect(await sql`SELECT * FROM agent_team_members`).toEqual([member]);
  } finally {
    await cleanup();
  }
});

it("enforces team membership, lifecycle and allow-only team grants", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [owner, maker] = await sql`INSERT INTO users(email)
      VALUES ('owner@teams.test'), ('maker@teams.test') RETURNING id`;
    const create = (name: string, person: string) => sql`
      INSERT INTO agent_teams(name,owner_user_id,created_by_user_id)
      VALUES (${name},${person},${maker!.id}) RETURNING id`;
    await expect(create("  ", owner!.id)).rejects.toMatchObject({ code: "23514" });
    const [a] = await create("Helpers", owner!.id);
    const [b] = await create("Helpers", maker!.id);
    await sql`INSERT INTO agent_profiles(agent_id,name) VALUES ('one','One'),('two','Two')`;
    const add = (team: string, agent: string, lead: boolean) => sql`
      INSERT INTO agent_team_members(team_id,agent_id,is_lead,position)
      VALUES (${team},${agent},${lead},0)`;
    await add(a!.id, "one", true);
    await expect(add(a!.id, "two", true)).rejects.toMatchObject({ code: "23505" });
    await expect(add(a!.id, "one", false)).rejects.toMatchObject({ code: "23505" });
    await add(b!.id, "one", false);

    const [role] = await sql`INSERT INTO roles(name) VALUES ('Helpers') RETURNING id`;
    const grant = (level: string | null, effect = "allow", team: string | null = a!.id, kind = "agent_team") =>
      sql`INSERT INTO role_entries(role_id,resource_kind,agent_team_id,level,effect)
          VALUES (${role!.id},${kind},${team},${level},${effect})`;
    for (const invalid of [grant("none"), grant(null, "deny"), grant("view", "allow", null),
      grant("view", "allow", a!.id, "folder_root")]) {
      await expect(invalid).rejects.toMatchObject({ code: "23514" });
    }
    await expect(grant("view", "allow", owner!.id)).rejects.toMatchObject({ code: "23503" });
    await grant("view", "allow", null, "folder_root");
    for (const level of ["view", "use", "edit", "manage"]) {
      await grant(level);
      await expect(grant("view")).rejects.toMatchObject({ code: "23505" });
      await sql`DELETE FROM role_entries WHERE agent_team_id = ${a!.id}`;
    }
    await grant("manage");
    await sql`DELETE FROM agent_teams WHERE id = ${b!.id}`;
    expect(await sql`SELECT * FROM agent_team_members WHERE team_id = ${b!.id}`).toHaveLength(0);
    expect(await sql`SELECT * FROM agent_profiles WHERE agent_id IN ('one','two')`).toHaveLength(2);
    for (const person of [owner!, maker!]) {
      await expect(sql`DELETE FROM users WHERE id = ${person.id}`).rejects.toMatchObject({ code: "23503" });
    }
    await sql`DELETE FROM agent_profiles WHERE agent_id = 'one'`;
    expect(await sql`SELECT agent_id,is_lead FROM agent_team_members`).toEqual([{ agent_id: null, is_lead: true }]);
    await sql`DELETE FROM agent_teams WHERE id = ${a!.id}`;
    expect(await sql`SELECT * FROM role_entries WHERE agent_team_id = ${a!.id}`).toHaveLength(0);
  } finally {
    await cleanup();
  }
});

it("preserves folders and invitations when adding Knowledge and an optional role", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const apply = (path: string) => sql.unsafe(readFileSync(
      new URL("../../packages/db-schema/sql/" + path, import.meta.url), "utf8",
    ));
    const shape = async () => ({
      constraints: await sql`select conname, pg_get_constraintdef(oid) as definition
        from pg_constraint where conrelid in ('folders'::regclass, 'invitations'::regclass)
        order by conname`,
      index: await sql`select pg_get_indexdef('folders_one_knowledge'::regclass) as definition`,
      column: await sql`select data_type, is_nullable, column_default from information_schema.columns
        where table_schema=current_schema() and table_name='invitations' and column_name='role_id'`,
    });
    const fresh = await shape();
    await sql`alter table invitations drop column role_id`;
    await sql`alter table folders drop column home_user_id, drop column kind`;
    await apply("migrations/047_home_page_folders.sql");
    expect(await sql`select conname from pg_constraint where conrelid='folders'::regclass
      and conname='folders_kind_check'`).toHaveLength(1);

    const owner = (await sql`insert into users(email) values ('owner56@test') returning id`)[0]!.id;
    const add = (id: string, kind: string, user: string | null = null) => sql`
      insert into folders(id,name,kind,home_user_id,created_by_user_id)
      values (${id},${id},${kind},${user},${owner})`;
    await add("first", "normal");
    await add("second", "normal");
    await add("People", "people_root");
    await add("home", "home", owner);
    const role = (await sql`insert into roles(name) values ('Members') returning id`)[0]!.id;
    await sql`insert into invitations(email,token_hash,created_by,accepted_at)
      values ('open@test','open',${owner},null), ('accepted@test','accepted',${owner},now())`;
    const rows = async () => ({
      folders: await sql`select * from folders order by id`,
      roles: await sql`select * from roles order by id`,
      invitations: await sql`select * from invitations order by id`,
    });
    const before = await rows();
    const migrate = () => apply("migrations/059_knowledge_folder.sql");
    await migrate();
    expect(await rows()).toEqual({
      ...before, invitations: before.invitations.map(row => ({ ...row, role_id: null })),
    });
    expect(await shape()).toEqual(fresh);
    await expect(add("unknown", "other")).rejects.toMatchObject({ code: "23514" });
    const other = (await sql`insert into users(email) values ('other56@test') returning id`)[0]!.id;
    await expect(add("invalid", "knowledge", other)).rejects.toMatchObject({ code: "23514" });
    await add("Knowledge", "knowledge");
    await expect(add("duplicate", "knowledge")).rejects.toMatchObject({ code: "23505" });
    await sql`update invitations set role_id=${role} where token_hash='open'`;
    const populated = await rows();
    await migrate();
    await apply("schema.sql");
    expect(await rows()).toEqual(populated);
    await sql`delete from roles where id=${role}`;
    expect(await sql`select role_id from invitations where token_hash='open'`).toEqual([{ role_id: null }]);
  } finally {
    await cleanup();
  }
}, 60000);

it("adds empty external references without changing existing cards", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const shape = async () => ({
      column: await sql`select data_type, is_nullable, column_default from information_schema.columns
        where table_schema=current_schema() and table_name='cards' and column_name='external_refs'`,
      checks: await sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint
        where conrelid='cards'::regclass and contype='c' order by conname`,
    });
    const fresh = await shape();
    await sql`alter table cards drop column external_refs`;
    const owner = (await sql`insert into users(email) values ('refs@test') returning id`)[0]!.id;
    await sql`insert into folders(id,name,created_by_user_id) values ('refs','Refs',${owner})`;
    await sql`insert into cards(id,folder_id,position_key,title,created_by_user_id)
      values ('a','refs','a','First',${owner}), ('b','refs','b','Second',${owner})`;
    const rows = () => sql`select * from cards order by id`;
    const before = await rows();
    await sql.unsafe(readFileSync(new URL(
      "../../packages/db-schema/sql/migrations/060_card_external_refs.sql", import.meta.url,
    ), "utf8"));
    expect(await rows()).toEqual(before.map(row => ({ ...row, external_refs: [] })));
    expect(await shape()).toEqual(fresh);
    await expect(sql`update cards set external_refs='{}'::jsonb`).rejects.toMatchObject({ code: "23514" });
  } finally {
    await cleanup();
  }
}, 60000);
it("adds the session index for card execution requests", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    await sql`DROP INDEX idx_card_execution_requests_session`;
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/061_card_execution_requests_session.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    expect(await sql`SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'card_execution_requests' AND indexname = 'idx_card_execution_requests_session'`)
      .toEqual([{ indexname: "idx_card_execution_requests_session" }]);
  } finally {
    await cleanup();
  }
});

it("adds the folder history index in creation order", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const definition = () => sql`SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'folder_operations' AND indexname = 'idx_folder_ops_history'`;
    const fresh = await definition();
    expect(fresh).toEqual([{ indexdef: expect.stringContaining("USING btree (folder_id, created_at DESC, id DESC)") }]);
    await sql`DROP INDEX idx_folder_ops_history`;
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/062_folder_history_index.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    expect(await definition()).toEqual(fresh);
  } finally {
    await cleanup();
  }
});

it.each(["fresh", "upgraded"])("supports usage attribution on the %s schema", async (setup) => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const apply = (name: string) => sql.unsafe(readFileSync(
      new URL("../../packages/db-schema/sql/migrations/" + name, import.meta.url), "utf8",
    ));
    if (setup === "upgraded") {
      await sql`ALTER TABLE session_statistics_facts
        DROP COLUMN payer_kind, DROP COLUMN payer_id,
        DROP COLUMN account_id, DROP COLUMN account_kind`;
      await apply("048_settings_page_grants.sql");
      await apply("058_agent_teams.sql");
    }

    const [role] = await sql`INSERT INTO roles(name) VALUES ('Usage readers') RETURNING id`;
    const grant = (id: string, effect = "allow", level: string | null = "view") => sql`
      INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level)
      VALUES (${role!.id},'settings_tab',${id},${effect},${level})`;
    const existingSettings = [
      "audit_log", "contradictions", "access_explain", "card_dispatch",
      "summaries", "node_placement", "session_review",
    ];
    for (const id of existingSettings) await grant(id);

    await sql`INSERT INTO sessions(session_id) VALUES ('usage-test')`;
    await sql`INSERT INTO session_statistics_facts
      (session_id,event_id,part_key,fact_kind,recorded_at,source_event_type,normalization_version,provider)
      VALUES ('usage-test',1,'usage','usage',now(),'result',1,'claude')`;

    const grants = () => sql`SELECT * FROM role_entries ORDER BY id`;
    const before = await grants();
    expect(before.some(row => row.settings_id === "usage_view_all")).toBe(false);
    if (setup === "upgraded") {
      await apply("069_usage_payer_attribution.sql");
      await apply("069_usage_payer_attribution.sql");
    }
    expect(await grants()).toEqual(before);
    expect(await sql`SELECT payer_kind,payer_id,account_id,account_kind
      FROM session_statistics_facts WHERE session_id='usage-test'`).toEqual([
      { payer_kind: null, payer_id: null, account_id: null, account_kind: null },
    ]);

    const attribute = (payer: string, account: string) => sql`
      UPDATE session_statistics_facts SET payer_kind=${payer}, account_kind=${account},
        payer_id='payer', account_id='account' WHERE session_id='usage-test'`;
    await expect(attribute("group", "team")).rejects.toMatchObject({ code: "23514" });
    await expect(attribute("user", "unknown")).rejects.toMatchObject({ code: "23514" });
    await attribute("user", "personal");
    await attribute("system", "team");

    await expect(grant("usage.view_all")).rejects.toMatchObject({ code: "23514" });
    await expect(grant("usage_view_all", "deny", null)).rejects.toMatchObject({ code: "23514" });
    await expect(grant("usage_view_all", "allow", "edit")).rejects.toMatchObject({ code: "23514" });
    await grant("usage_view_all");
  } finally {
    await cleanup();
  }
});


it("adds summary storage without changing existing profiles or sessions", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/068_summary_agents.sql", import.meta.url), "utf8",
    ) + readFileSync(
      new URL("../../packages/db-schema/sql/migrations/071_summary_agent_callers.sql", import.meta.url), "utf8",
    );
    const shape = () => sql`SELECT table_name, column_name, data_type, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = current_schema()
        AND (table_name = 'summary_invocations'
          OR (table_name = 'agent_profiles' AND column_name IN ('summary_mode', 'summary_result_form'))
          OR (table_name = 'sessions' AND column_name = 'summary_run'))
      ORDER BY table_name, ordinal_position`;
    const fresh = await shape();
    expect(fresh).toHaveLength(14);
    await sql.unsafe(migration);
    expect(await shape()).toEqual(fresh);

    await sql`DROP TABLE summary_invocations`;
    await sql`ALTER TABLE agent_profiles DROP COLUMN summary_mode, DROP COLUMN summary_result_form`;
    await sql`ALTER TABLE sessions DROP COLUMN summary_run`;
    const profiles = () => sql`SELECT * FROM agent_profiles WHERE agent_id = 'summary-test'`;
    const sessions = () => sql`SELECT * FROM sessions WHERE session_id = 'summary-test'`;
    await sql`INSERT INTO agent_profiles (agent_id, name) VALUES ('summary-test', 'Summary Test')`;
    await sql`INSERT INTO sessions (session_id, agent_id) VALUES ('summary-test', 'summary-test')`;
    const existingProfiles = await profiles();
    const existingSessions = await sessions();

    await sql.unsafe(migration);
    expect(await shape()).toEqual(fresh);
    expect(await profiles()).toEqual(existingProfiles.map(row => ({
      ...row, summary_mode: false, summary_result_form: null,
    })));
    expect(await sessions()).toEqual(existingSessions.map(row => ({ ...row, summary_run: false })));
  } finally {
    await cleanup();
  }
}, 60000);

it("checks summary form types and retains invocation data after profile and session deletion", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    await sql`INSERT INTO agent_profiles (agent_id, name, summary_mode, summary_result_form)
      VALUES ('summary-test', 'Summary Test', true, '{"done":{"type":"boolean"}}')`;
    for (const invalid of ["null", "[]", "true", "1", '"text"']) {
      await expect(sql`UPDATE agent_profiles SET summary_result_form = ${invalid}::text::jsonb
        WHERE agent_id = 'summary-test'`).rejects.toMatchObject({ code: "23514" });
    }
    await sql`UPDATE agent_profiles SET summary_result_form = NULL WHERE agent_id = 'summary-test'`;
    await sql`INSERT INTO sessions (session_id, agent_id, summary_run)
      VALUES ('summary-test', 'summary-test', true)`;
    const [actor] = await sql`INSERT INTO users (email) VALUES ('summary-test@test') RETURNING id`;
    const [audit] = await sql`INSERT INTO audit_entries (entry_type, action, result, channel, user_id)
      VALUES ('read', 'summary.invoke', 'allowed', 'mcp', ${actor!.id}) RETURNING id, occurred_at::text`;
    await sql`INSERT INTO summary_invocations (
      caller_user_id, agent_profile_id, agent_owner_user_id, session_id, request_text,
      validated_result, raw_result, status, audit_entry_id, audit_occurred_at
    ) VALUES (
      ${actor!.id}, 'summary-test', ${actor!.id}, 'summary-test', 'Is it done?',
      '{"done":true}', 'Yes', 'succeeded', ${audit!.id}, ${audit!.occurred_at}::text::timestamptz
    )`;
    const invocations = () => sql`SELECT * FROM summary_invocations WHERE agent_profile_id = 'summary-test'`;
    const before = await invocations();
    expect(before).toHaveLength(1);
    await sql.unsafe(readFileSync(
      new URL("../../packages/db-schema/sql/migrations/068_summary_agents.sql", import.meta.url), "utf8",
    ));
    await sql`DELETE FROM sessions WHERE session_id = 'summary-test'`;
    await sql`DELETE FROM agent_profiles WHERE agent_id = 'summary-test'`;
    await sql`DELETE FROM users WHERE id = ${actor!.id}`;
    expect(await invocations()).toEqual(before);
    expect(await sql`SELECT a.action FROM audit_entries a JOIN summary_invocations i
      ON (a.id, a.occurred_at) = (i.audit_entry_id, i.audit_occurred_at)`)
      .toEqual([{ action: "summary.invoke" }]);
  } finally {
    await cleanup();
  }
}, 60000);

it.each(["fresh", "upgraded", "partial"])("enforces Claude account ownership on the %s schema", async (setup) => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const constraints = () => sql`
      SELECT conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid = 'claude_central_accounts'::regclass
      ORDER BY conname`;
    const freshConstraints = await constraints();
    if (setup === "upgraded") {
      await sql`ALTER TABLE claude_central_accounts DROP COLUMN owner_user_id, DROP COLUMN kind`;
    } else if (setup === "partial") {
      await sql`ALTER TABLE claude_central_accounts
        DROP CONSTRAINT claude_central_accounts_kind_check,
        DROP CONSTRAINT claude_central_accounts_kind_owner_check,
        DROP CONSTRAINT claude_central_accounts_owner_user_id_fkey`;
    }
    const [legacy] = await sql`INSERT INTO claude_central_accounts (id, email, plan, priority)
      VALUES (gen_random_uuid(), 'team@test', 'max', 10) RETURNING *`;
    const migration = readFileSync(
      new URL("../../packages/db-schema/sql/migrations/070_personal_claude_accounts.sql", import.meta.url), "utf8",
    );
    await sql.unsafe(migration);
    await sql.unsafe(migration);
    expect(await constraints()).toEqual(freshConstraints);
    expect(await sql`SELECT * FROM claude_central_accounts`).toEqual([
      { ...legacy, kind: "team", owner_user_id: null },
    ]);

    const [owner] = await sql`INSERT INTO users (email) VALUES ('personal@test') RETURNING id`;
    const addAccount = (kind: string, ownerId: string | null) => sql`
      INSERT INTO claude_central_accounts (id, email, kind, owner_user_id)
      VALUES (gen_random_uuid(), 'personal@test', ${kind}, ${ownerId})`;
    await expect(addAccount("personal", null)).rejects.toMatchObject({ code: "23514" });
    await expect(addAccount("team", owner!.id)).rejects.toMatchObject({ code: "23514" });
    await expect(addAccount("unknown", null)).rejects.toMatchObject({ code: "23514" });
    await addAccount("personal", owner!.id);
    await expect(sql`DELETE FROM users WHERE id = ${owner!.id}`).rejects.toMatchObject({ code: "23503" });
    expect(await sql`SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema() AND indexname = 'idx_claude_central_accounts_owner_user_id'`)
      .toEqual([{ indexname: "idx_claude_central_accounts_owner_user_id" }]);
  } finally {
    await cleanup();
  }
});
