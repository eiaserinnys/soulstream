import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlannerRepository } from "../src/planner/planner_repository.js";
import { createLiveDbSqlResolver } from "../src/runtime/live_db_sql.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

import { plannerAdmin as admin } from "./helpers/planner_admin.js";

describe("folder planner PostgreSQL", () => {
  let h: PagePostgresHarness;
  let repo: PlannerRepository;
  beforeAll(async () => {
    h = await createPagePostgresHarness({ summarySessions: true });
    repo = new PlannerRepository(createLiveDbSqlResolver({ sql: h.liveSql }));
    for (const n of ["a", "b", "claude"] as const) {
      await h.sql`INSERT INTO pages(id,title,version,metadata) VALUES (${`p-${n}`},${`Folder ${n}`},1,'{"starred":true}')`;
      await h.sql`INSERT INTO folders(id,name,project_page_id) VALUES (${n},${n},${`p-${n}`})`;
      await h.sql`INSERT INTO planner_starred_page_order(page_id,position) VALUES (${`p-${n}`},${n === "a" ? 0 : n === "b" ? 1 : 2})`;
    }
    await h.sql`INSERT INTO cards(id,folder_id,position_key,title,status) VALUES ('i','b','a0','Card','done')`;
    await h.sql`INSERT INTO sessions(session_id,folder_id,status) VALUES ('session','b','idle')`;
    await h.sql`INSERT INTO blocks(id,page_id,position_key,block_type,properties) VALUES ('ref','p-b','a0','session_ref','{"sessionId":"session","primary":true}')`;
  }, 60_000);
  afterAll(async () => {
    await h?.cleanup();
  });
  it("lists folders while excluding system folders", async () => {
    const first = await repo.getStarredFolders({ limit: 1 }, admin);
    expect(first.items.map((x) => x.folder.id)).toEqual(["a"]);
    expect(first.items[0]?.folder).not.toHaveProperty("checklistEnabled");
    const second = await repo.getStarredFolders({ limit: 1, cursor: first.nextCursor! }, admin);
    expect(second.items.map((x) => x.folder.id)).toEqual(["b"]);
    expect(second.nextCursor).toBeNull();
    expect(second.items[0]).toMatchObject({ itemTotal: 1, completedItemCount: 1, itemCounts: { done: 1 } });
  });
  it("uses page mounts for today and returns one session despite two ownership references", async () => {
    expect((await repo.getSessions("b", { limit: 20 }, admin)).items.map((x) => x.agentSessionId)).toEqual([
      "session",
    ]);
    expect(await repo.getFolder("b", { limit: 20 }, admin)).toMatchObject({
      folder: { id: "b" },
      cards: [{ id: "i" }],
    });
  });
  it("keeps supervisor review out of the owner today view", async () => {
    await h.sql`INSERT INTO cards(id,folder_id,position_key,title,status) VALUES ('supervisor','a','s','Supervisor','supervisor_review'),('review','a','r','Review','review')`;
    const today = await repo.getToday(admin);
    expect(today.attention.map((card) => card.id)).toContain("review");
    expect([...today.attention, ...today.running, ...today.queued].map((card) => card.id)).not.toContain(
      "supervisor",
    );
    await h.sql`DELETE FROM cards WHERE id IN ('supervisor','review')`;
  });
  it("filters before review and session limits and guards page references", async () => {
    const reader = { visible: ["b"], sessions: ["b"], viewer: undefined, can: async () => false };
    await h.sql`INSERT INTO sessions(session_id,folder_id,status,review_state,updated_at)
      SELECT 'limit-'||n, CASE WHEN n%2=0 THEN 'b' ELSE 'a' END,'idle','needs_review',now()+n*interval '1 second'
      FROM generate_series(1,104) n`;
    const today = await repo.getToday(reader);
    expect(today.reviewSessionIds).toEqual(Array.from({ length: 50 }, (_, i) => "limit-" + (104 - 2 * i)));
    let cursor: string | undefined;
    const ids: string[] = [];
    do {
      const page = await repo.getSessions("b", { limit: 10, cursor }, reader);
      if (page.nextCursor) expect(page.items).toHaveLength(10);
      ids.push(...page.items.map((s) => s.agentSessionId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual([...Array.from({ length: 52 }, (_, i) => "limit-" + (104 - 2 * i)), "session"]);
    expect(await repo.getFolder("a", { limit: 2 }, reader)).toBeNull();
    expect(await repo.getFolder("b", { limit: 2 }, reader)).toMatchObject({
      blocks: [],
      canOpenPage: false,
      canEditPage: false,
    });
    await h.sql`DELETE FROM sessions WHERE session_id LIKE 'limit-%'`;
  });
  it("reorders by page ID and detects stale star membership", async () => {
    expect(await repo.moveStarredFolder({ pageId: "p-b", beforePageId: "p-a" })).toMatchObject({
      changed: true,
    });
    expect((await repo.getStarredFolders({ limit: 20 }, admin)).items.map((x) => x.folder.id)).toEqual([
      "b",
      "a",
    ]);
    await h.sql`UPDATE folders SET archived=TRUE WHERE id='b'`;
    await expect(repo.moveStarredFolder({ pageId: "p-b", beforePageId: null })).rejects.toThrow(
      "active starred folder",
    );
  });
});
