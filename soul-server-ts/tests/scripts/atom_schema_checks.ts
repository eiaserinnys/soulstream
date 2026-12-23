import type { Sql } from "postgres";
import { expect } from "vitest";

export async function expectEmptyAtomTables(sql: Sql) {
  expect(await sql`SELECT * FROM atom_connection`).toEqual([]);
  expect(await sql`SELECT * FROM atom_branch_mappings`).toEqual([]);
  expect(await sql`SELECT * FROM atom_profile_keys`).toEqual([]);
  expect(await sql`SELECT * FROM atom_import_handovers`).toEqual([]);
}

export async function checkAtomConstraints(sql: Sql) {
  const [connection] = await sql`
    INSERT INTO atom_connection (admin_key) VALUES ('test-key')
    RETURNING auto_sync, version, import_decision
  `;
  expect(connection).toEqual({ auto_sync: false, version: 1, import_decision: null });
  await expect(sql`INSERT INTO atom_connection (admin_key) VALUES ('second-key')`)
    .rejects.toMatchObject({ code: "23505" });

  const [user] = await sql`INSERT INTO users (email) VALUES ('atom-user@example.test') RETURNING id`;
  await sql`
    INSERT INTO folders (id, name, created_by_user_id)
    VALUES ('atom-folder', 'Atom', ${user!.id}), ('other-folder', 'Other', ${user!.id})
  `;
  const [branch] = await sql`
    INSERT INTO atom_branch_mappings (atom_node_id, folder_id, atom_node_title)
    VALUES (gen_random_uuid(), 'atom-folder', 'Branch'), (gen_random_uuid(), 'atom-folder', 'Second')
    RETURNING atom_node_id
  `;
  await expect(sql`
    INSERT INTO atom_branch_mappings (atom_node_id, folder_id, atom_node_title)
    VALUES (${branch!.atom_node_id}, 'other-folder', 'Branch')
  `).rejects.toMatchObject({ code: "23505" });

  const [group] = await sql`INSERT INTO groups (name) VALUES ('Atom test group') RETURNING id`;
  await sql`INSERT INTO mcp_profiles (id) VALUES ('atom-user-profile'), ('atom-group-profile')`;
  await sql`
    INSERT INTO mcp_servers (id, type, config, node_scope)
    VALUES ('atom-test-server', 'streamable_http', '{}', '{}')
  `;
  await sql`
    INSERT INTO atom_profile_keys (profile_id, atom_key_id, user_id, group_id, mcp_server_id)
    VALUES ('atom-user-profile', gen_random_uuid(), ${user!.id}, NULL, 'atom-test-server'),
           ('atom-group-profile', gen_random_uuid(), NULL, ${group!.id}, 'atom-test-server')
  `;
  await expect(sql`
    UPDATE atom_profile_keys SET group_id = ${group!.id} WHERE profile_id = 'atom-user-profile'
  `).rejects.toMatchObject({ code: "23514" });

  const [grant] = await sql`
    INSERT INTO atom_import_handovers (kind, atom_id) VALUES ('grant', gen_random_uuid())
    RETURNING atom_id
  `;
  await expect(sql`
    INSERT INTO atom_import_handovers (kind, atom_id) VALUES ('grant', ${grant!.atom_id})
  `).rejects.toMatchObject({ code: "23505" });
  await sql`
    INSERT INTO atom_import_handovers (kind, atom_id, user_id)
    VALUES ('account', ${grant!.atom_id}, ${user!.id})
  `;

  await sql`DELETE FROM folders WHERE id IN ('atom-folder', 'other-folder')`;
  expect(await sql`SELECT * FROM atom_branch_mappings`).toEqual([]);
  await sql`DELETE FROM users WHERE id = ${user!.id}`;
  await sql`DELETE FROM groups WHERE id = ${group!.id}`;
  expect(await sql`
    SELECT profile_id, user_id, group_id FROM atom_profile_keys ORDER BY profile_id
  `).toEqual([
    { profile_id: "atom-group-profile", user_id: null, group_id: null },
    { profile_id: "atom-user-profile", user_id: null, group_id: null },
  ]);
  expect(await sql`SELECT kind FROM atom_import_handovers`).toEqual([{ kind: "grant" }]);

  await sql`DELETE FROM mcp_profiles WHERE id IN ('atom-user-profile', 'atom-group-profile')`;
  expect(await sql`SELECT * FROM atom_profile_keys`).toEqual([]);
  await sql`DELETE FROM atom_connection`;
  expect(await sql`SELECT * FROM atom_import_handovers`).toEqual([]);
}
