import { expect, it } from "vitest";
import { filterSummaryResult } from "../src/summary-agent/live_summary_result.js";
import type { ItemLink, ResultForm } from "../src/summary-agent/result_form.js";
import type { PostgresQuerySql } from "../src/runtime/postgres_query_adapter.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("rechecks folder, card, document and page visibility on each read", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [viewer, owner] = await sql<{ id: string }[]>`
      INSERT INTO users(email) VALUES ('viewer@example.test'),('private@example.test') RETURNING id`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('Summary readers') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${viewer!.id})`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES
      ('shared','Shared','normal',null),('denied','Denied','normal',null),('private','Private','home',${owner!.id})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level,effect) VALUES
      (${role!.id},'folder_root',null,'view','allow'),(${role!.id},'folder','denied',null,'deny')`;
    const output: Record<string, ItemLink> = {};
    for (const folder of ["shared", "denied", "private"]) {
      await sql`INSERT INTO cards(id,folder_id,position_key,title) VALUES (${folder},${folder},${folder},'Card')`;
      await sql`INSERT INTO markdown_documents(id,folder_id,title,body) VALUES (${folder},${folder},'Document','')`;
      await sql`INSERT INTO pages(id,folder_id,title) VALUES (${folder},${folder},${folder})`;
      for (const kind of ["folder", "card", "document", "page"] as const) {
        output[folder + kind] = { kind, id: folder };
      }
    }
    output.missing = { kind: "card", id: "missing" };
    const form: ResultForm = Object.fromEntries(Object.keys(output).map(name => [name, { type: "item_link" }]));
    const expected = Object.fromEntries(Object.entries(output).filter(([name]) => name.startsWith("shared")));
    expect(await filterSummaryResult(sql as unknown as PostgresQuerySql, viewer!.id, form, output)).toEqual(expected);
    await sql`DELETE FROM role_entries WHERE role_id = ${role!.id} AND resource_kind='folder_root'`;
    expect(await filterSummaryResult(sql as unknown as PostgresQuerySql, viewer!.id, form, output)).toEqual({});
  } finally {
    await cleanup();
  }
}, 120_000);
