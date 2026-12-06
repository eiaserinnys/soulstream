import { expect, it } from "vitest";
import { createPagePostgresHarness } from "./page/page_postgres_harness.js";

it("current schema stores check items and notes without disturbing card content", async () => {
  const harness = await createPagePostgresHarness({ currentSchema: true });
  try {
    const numberSchema = await harness.sql`SELECT
      EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='cards'::regclass AND attname='number' AND NOT attisdropped) AS has_number,
      EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='cards'::regclass AND conname='cards_live_number_check') AS has_number_check`;
    expect(numberSchema).toEqual([{ has_number: true, has_number_check: true }]);

    await harness.sql`INSERT INTO folders(id,name) VALUES ('items-folder','확인 항목 schema')`;
    await harness.sql`INSERT INTO cards(id,folder_id,position_key,title,request,status,version,updated_at)
      VALUES ('old-card','items-folder','a','기존 카드','기존 요청','running',7,'2026-10-01T10:00:00Z')`;
    await harness.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body,created_at)
      VALUES ('old-comment','old-card','user','comment','기존 커멘트','2026-10-01T10:01:00Z'),
             ('old-spoken','old-card','user','spoken','기존 발언','2026-10-01T10:02:00Z')`;
    await harness.sql`INSERT INTO card_reports(id,card_id,title,format,body,created_at)
      VALUES ('old-report','old-card','기존 보고','markdown','기존 보고 본문','2026-10-01T10:03:00Z')`;

    expect(await harness.sql`SELECT title,request,status,version,items,now FROM cards WHERE id='old-card'`)
      .toEqual([{ title: "기존 카드", request: "기존 요청", status: "running", version: 7, items: [], now: null }]);
    expect(await harness.sql`SELECT id,kind,body,item_id FROM card_comments WHERE card_id='old-card' ORDER BY id`)
      .toEqual([
        { id: "old-comment", kind: "comment", body: "기존 커멘트", item_id: null },
        { id: "old-spoken", kind: "spoken", body: "기존 발언", item_id: null },
      ]);
    expect(await harness.sql`SELECT id,title,body FROM card_reports WHERE card_id='old-card'`)
      .toEqual([{ id: "old-report", title: "기존 보고", body: "기존 보고 본문" }]);

    await harness.sql`INSERT INTO cards(id,folder_id,position_key,title) VALUES ('new-card','items-folder','b','새 카드')`;
    expect(await harness.sql`SELECT items,now FROM cards WHERE id='new-card'`).toEqual([{ items: [], now: null }]);
    await harness.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body)
      VALUES ('new-note','old-card','agent','note','새 노트')`;
    await expect(harness.sql`UPDATE cards SET items=NULL WHERE id='new-card'`).rejects.toMatchObject({ code: "23502" });
    await expect(harness.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body)
      VALUES ('bad-kind','old-card','agent','unknown','잘못된 종류')`).rejects.toMatchObject({ code: "23514" });
  } finally {
    await harness.cleanup();
  }
}, 60000);
