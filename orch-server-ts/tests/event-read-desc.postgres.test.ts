import { readFile } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decidePostgresTests } from "../../packages/db-schema/scripts/postgres-test-policy.mjs";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

const describePostgres = decidePostgresTests().backendAvailable ? describe : describe.skip;

describePostgres("event read order in PostgreSQL", () => {
  let harness: PagePostgresHarness;
  let repository: EventReadRepository;

  beforeAll(async () => {
    harness = await createPagePostgresHarness();
    const schema = await readFile(new URL("../../packages/db-schema/sql/schema.sql", import.meta.url), "utf8");
    const eventRead = schema.slice(schema.indexOf("CREATE OR REPLACE FUNCTION event_read("), schema.indexOf("-- 18. event_read_one"));
    await harness.sql.unsafe(eventRead);
    await harness.sql`INSERT INTO sessions (session_id, node_id) VALUES ('read-order', 'node-a')`;
    await harness.sql`
      INSERT INTO events (session_id, id, event_type, payload, created_at)
      VALUES
        ('read-order', 1, 'tool_result', '{"result":"old"}'::jsonb, '2026-11-10T00:00:00Z'),
        ('read-order', 2, 'user_message', '{}'::jsonb, '2026-11-10T00:00:00Z'),
        ('read-order', 3, 'tool_result', '{"result":"middle"}'::jsonb, '2026-11-11T00:00:00Z'),
        ('read-order', 4, 'assistant_message', '{}'::jsonb, '2026-11-11T00:00:00Z'),
        ('read-order', 5, 'tool_result', '{"result":"latest"}'::jsonb, '2026-11-12T00:00:00Z'),
        ('read-order', 6, 'tool_result', '{"result":"outside period"}'::jsonb, '2026-11-13T00:00:00Z'),
        ('read-order', 7, 'metadata', '{"metadata_type":"a"}'::jsonb, '2026-11-10T12:00:00Z'),
        ('read-order', 8, 'metadata', '{"metadata_type":"b"}'::jsonb, '2026-11-11T12:00:00Z'),
        ('read-order', 9, 'metadata', '{"metadata_type":"a"}'::jsonb, '2026-11-13T00:00:00Z'),
        ('read-order', 10, 'assistant_message', '{"metadata_type":"a"}'::jsonb, '2026-11-11T06:00:00Z')
    `;
    repository = new EventReadRepository(harness.sql as unknown as SqlClient);
  }, 60_000);

  afterAll(async () => await harness?.cleanup());

  it("returns the latest matching events in descending order while preserving ascending reads", async () => {
    const period = { since: "2026-11-10T00:00:00Z", until: "2026-11-13T00:00:00Z" };
    for (const range of [undefined, period]) {
      const newest = await repository.readEvents("read-order", 0, 2, ["tool_result"], range, undefined, "desc");
      expect(newest.map((event) => event.id)).toEqual(range ? [5, 3] : [6, 5]);
      for (const order of [undefined, "asc"] as const) {
        const oldest = await repository.readEvents("read-order", 0, 2, ["tool_result"], range, undefined, order);
        expect(oldest.map((event) => event.id)).toEqual([1, 3]);
      }
    }
  });

  const ids = (rows: Array<{ id: number }>) => rows.map((event) => event.id);
  const narrow = { since: "2026-11-10T12:00:00Z", until: "2026-11-13T00:00:00Z" };

  it("reads the default ascending path with and without a period", async () => {
    expect(ids(await repository.readEvents("read-order", 0, 3))).toEqual([1, 2, 3]);
    expect(ids(await repository.readEvents("read-order", 2, 3))).toEqual([3, 4, 5]);
    expect(ids(await repository.readEvents("read-order", 0, 20, undefined, narrow))).toEqual([3, 4, 5, 7, 8, 10]);
    expect(ids(await repository.readEvents("read-order", 0, 20, [], narrow, undefined, "desc"))).toEqual([10, 8, 7, 5, 4, 3]);
  });

  it("filters metadata rows by event type and metadata type in both orders", async () => {
    const ascTypes = await repository.readEvents("read-order", 0, 20, ["metadata"], undefined, ["a"], "asc");
    expect(ids(ascTypes)).toEqual([7, 9]);
    expect(ids(await repository.readEvents("read-order", 0, 20, ["metadata"], narrow, ["a"]))).toEqual([7]);
    expect(ids(await repository.readEvents("read-order", 0, 20, ["assistant_message"], undefined, ["a"]))).toEqual([10]);
    expect(ids(await repository.readEvents("read-order", 0, 20, undefined, undefined, ["a"]))).toEqual([7, 9, 10]);

    expect(ids(await repository.readEvents("read-order", 0, 20, ["assistant_message"], undefined, ["a"], "desc"))).toEqual([9, 7]);
    expect(ids(await repository.readEvents("read-order", 0, 20, ["assistant_message"], narrow, ["a"], "desc"))).toEqual([7]);
    expect(ids(await repository.readEvents("read-order", 7, 20, undefined, undefined, ["a", "b"], "desc"))).toEqual([9, 8]);
    expect(ids(await repository.readEvents("read-order", 0, 1, undefined, undefined, ["a"], "desc"))).toEqual([9]);
  });
});
