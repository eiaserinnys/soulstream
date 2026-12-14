import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFullSchemaPostgresHarness,
  hasFullSchemaPostgresBackend,
  type FullSchemaPostgresHarness,
} from "./full_schema_postgres_harness.js";

const describePostgres = hasFullSchemaPostgresBackend ? describe : describe.skip;

describePostgres("external LLM actor provenance PostgreSQL", () => {
  let harness: FullSchemaPostgresHarness;

  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
  }, 120_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  it("keeps agent and system custom view provenance and accepts llm actors", async () => {
    await harness.sql`
      INSERT INTO folders (created_by_user_id, id, name, sort_order)
      VALUES (creation_owner(NULL, NULL), 'folder-llm-actor', 'LLM actor', 1)
    `;
    await harness.sql`
      INSERT INTO sessions (created_by_user_id, session_id, node_id, status, session_type, folder_id)
      VALUES (creation_owner(NULL, NULL), 'sess-llm-actor', 'node-test', 'completed', 'codex', 'folder-llm-actor')
    `;
    await harness.sql`
      INSERT INTO board_items (created_by_user_id, id, folder_id, membership_kind, item_type, item_id)
      VALUES
        (creation_owner(NULL, NULL), 'item-view-agent', 'folder-llm-actor', 'primary', 'custom_view', 'view-agent'),
        (creation_owner(NULL, NULL), 'item-view-system', 'folder-llm-actor', 'primary', 'custom_view', 'view-system'),
        (creation_owner(NULL, NULL), 'item-view-llm', 'folder-llm-actor', 'primary', 'custom_view', 'view-llm')
    `;
    await harness.sql`
      INSERT INTO board_custom_views (
        id, board_item_id, title, html,
        created_actor_kind, created_session_id,
        updated_actor_kind, updated_session_id
      ) VALUES
        (
          'view-agent', 'item-view-agent', 'Agent view', '<p>agent</p>',
          'agent', 'sess-llm-actor', 'agent', 'sess-llm-actor'
        ),
        (
          'view-system', 'item-view-system', 'System view', '<p>system</p>',
          'system', NULL, 'system', NULL
        ),
        (
          'view-llm', 'item-view-llm', 'LLM view', '<p>llm</p>',
          'llm', NULL, 'llm', NULL
        )
    `;

    const rows = await harness.sql<Array<{
      id: string;
      created_actor_kind: string;
      updated_actor_kind: string;
    }>>`
      SELECT id, created_actor_kind, updated_actor_kind
      FROM board_custom_views
      ORDER BY id
    `;
    expect(rows).toEqual([
      { id: "view-agent", created_actor_kind: "agent", updated_actor_kind: "agent" },
      { id: "view-llm", created_actor_kind: "llm", updated_actor_kind: "llm" },
      { id: "view-system", created_actor_kind: "system", updated_actor_kind: "system" },
    ]);

    await expect(harness.sql`
      INSERT INTO board_items (created_by_user_id, id, folder_id, membership_kind, item_type, item_id)
      VALUES (creation_owner(NULL, NULL), 'item-view-bogus', 'folder-llm-actor', 'primary', 'custom_view', 'view-bogus')
    `).resolves.toBeDefined();
    await expect(harness.sql`
      INSERT INTO board_custom_views (id, board_item_id, created_actor_kind)
      VALUES ('view-bogus', 'item-view-bogus', 'robot')
    `).rejects.toThrow();
  });

  it("accepts llm actors on operation logs while still rejecting unknown actors", async () => {
    await harness.sql`
      INSERT INTO folders (created_by_user_id, id, name, sort_order)
      VALUES (creation_owner(NULL, NULL), 'folder-llm-operation', 'LLM operation', 2)
    `;
    await expect(harness.sql`
      INSERT INTO folder_operations (
        id, folder_id, target_kind, target_id, operation_type,
        actor_kind, actor_session_id, actor_user_id
      ) VALUES (
        'op-llm-folder', 'folder-llm-operation', 'folder', 'folder-llm-operation',
        'external_write', 'llm', NULL, NULL
      )
    `).resolves.toBeDefined();
    await expect(harness.sql`
      INSERT INTO folder_operations (
        id, folder_id, target_kind, target_id, operation_type, actor_kind
      ) VALUES (
        'op-robot-folder', 'folder-llm-operation', 'folder', 'folder-llm-operation',
        'external_write', 'robot'
      )
    `).rejects.toThrow();

    await harness.sql`
      INSERT INTO pages (id, title, version)
      VALUES ('page-llm-operation', 'LLM operation page', 1)
    `;
    await expect(harness.sql`
      INSERT INTO block_operations (
        id, page_id, operation_type, actor_kind, idempotency_key,
        expected_version, result_version
      ) VALUES (
        'op-llm-block', 'page-llm-operation', 'set_block_text', 'llm',
        'op-llm-block-key', 1, 2
      )
    `).resolves.toBeDefined();
  });

  it("has no actor or completion CHECK in the schema that rejects llm", async () => {
    const actorColumns = [
      "actor_kind", "created_actor_kind", "updated_actor_kind", "completed_kind",
    ];
    const checks = await harness.sql<Array<{
      table_name: string;
      constraint_name: string;
      definition: string;
    }>>`
      SELECT cls.relname AS table_name,
             con.conname AS constraint_name,
             pg_get_constraintdef(con.oid) AS definition
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
      WHERE con.contype = 'c'
        AND cls.relnamespace = current_schema()::regnamespace
        AND att.attname = ANY (${actorColumns})
        AND con.conkey IS NOT NULL
        AND array_length(con.conkey, 1) = 1
    `;
    expect(checks.length).toBeGreaterThan(0);
    const hostile = checks.filter((check) => !check.definition.includes("'llm'"));
    expect(hostile).toEqual([]);
  });
});
