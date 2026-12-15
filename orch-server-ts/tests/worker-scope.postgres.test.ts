import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import {
  SessionReadCompositeRepository,
  createSessionStartSources,
} from "../src/control_plane/repositories/session_read_composite.js";

it("excludes hidden folders, running sessions and assigned cards before sending the bundle", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    for (const id of ["A", "B"]) {
      await sql`INSERT INTO folders(id,name) VALUES (${id},${id})`;
      await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES (${id},${id},'running')`;
    }
    await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES ('caller','A','running')`;
    await sql`INSERT INTO cards(id,title,position_key,folder_id,assignee_kind,assignee_session_id)
      VALUES ('hidden','Hidden','a','B','session','caller')`;
    const reads = new SessionReadCompositeRepository(
      new SessionReadRepository(sql as never),
      {} as never,
      {} as never,
      createSessionStartSources(sql as never),
    );
    const member = await reads.getSessionStartBundle("caller", 15, ["A"]);
    expect(member.folders.map((f) => f.id)).toEqual(["A"]);
    expect(member.resumeContext.runningSessions).toMatchObject({
      total: 1,
      sessions: [{ session_id: "A" }],
    });
    expect(member.assignedCardContext).toMatchObject({ total: 0, cards: [] });
    const admin = await reads.getSessionStartBundle("caller", 15);
    expect(admin.resumeContext.runningSessions.total).toBe(2);
    expect(admin.assignedCardContext.cards[0]?.id).toBe("hidden");
  } finally {
    await db.cleanup();
  }
}, 60000);
