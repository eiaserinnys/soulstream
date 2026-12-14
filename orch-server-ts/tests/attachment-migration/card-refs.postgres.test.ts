// 이전이 끝난 뒤의 카드 DB 모양을 직접 심는다. 모양의 출처는 이전 도구 backfill_card_refs.ts가
// 삭제 전 main(d34ca69093d1c0689400003fde6bfb53ce3976f6)에서 쓰던 열과 값이다.
//  - cards.attachment_refs, card_reports.attachment_refs, card_comments.attachment_refs: [{ attachment_id, legacy_url }]
//  - cards.items[].evidence[]: 이전 뒤에는 url 대신 attachment_id만 남는다
//  - cards.attachments, 본문, folder_operations.payload_json은 원문 그대로 둔다
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AttachmentReadActor } from "../../src/attachments/attachment_read_service.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "../page/page_postgres_harness.js";
import { createLiveTestAttachmentService } from "./live_attachment_access_fixture.js";

const cardId = "card-ref-target";
const otherCardId = "card-ref-other";
const legacyUrl = (path: string) => `/api/attachments/files?${new URLSearchParams({ nodeId: "node-a", path })}`;

describe("migrated card attachment refs PostgreSQL read contract", () => {
  let harness: PagePostgresHarness;

  beforeAll(async () => {
    harness = await createPagePostgresHarness({ currentSchema: true });
    await harness.sql`INSERT INTO folders (id, name) VALUES
      ('card-ref-folder', '첨부 ref 검증'), ('card-ref-other-folder', '다른 권한 폴더')`;
    await harness.sql`
      INSERT INTO sessions (session_id, node_id, folder_id)
      VALUES ('card-ref-producer', 'node-a', 'card-ref-folder')
    `;
    for (const [id, size] of [["asset-shared", 8], ["asset-report", 10], ["asset-comment", 11], ["asset-note", 12], ["asset-unlinked", 13]] as const) {
      await harness.sql`
        INSERT INTO file_assets (
          id, storage_key, storage_purpose, storage_endpoint, storage_bucket,
          original_name, mime_type, byte_size, upload_status, source_session_id
        ) VALUES (
          ${id}, ${`private/${id}`}, 'attachment', 'https://r2.example.test', 'private-attachments',
          ${`${id}.png`}, 'image/png', ${size}, 'committed', 'card-ref-producer'
        )
      `;
    }
    await harness.sql`
      INSERT INTO cards (
        id, folder_id, position_key, title, request, attachments, attachment_refs, items, version
      ) VALUES (
        ${cardId}, 'card-ref-folder', 'a0', '첨부 카드', ${`요청 ![첨부](${legacyUrl("request.png")})`},
        ${harness.sql.json([{ nodeId: "node-a", path: "structured.png", name: "structured.png" }])}::jsonb,
        ${harness.sql.json([{ attachment_id: "asset-shared", legacy_url: legacyUrl("request.png") }])}::jsonb,
        ${harness.sql.json([{
          id: 1, title: "검증 항목", state: "done", result: "결과",
          evidence: [{ type: "image", label: "현재 증거", attachment_id: "asset-shared" }],
          caveat: "항목 주의", rev: 4, confirmed: null, fixOpen: 0, reopened: null, from: null,
          createdAt: "2026-10-16T00:00:00.000Z", reportedAt: null,
        }])}::jsonb,
        8
      )
    `;
    await harness.sql`
      INSERT INTO cards (id, folder_id, position_key, title, request, version)
      VALUES (${otherCardId}, 'card-ref-folder', 'a1', '다른 카드', '그대로', 3)
    `;
    await harness.sql`
      INSERT INTO card_reports (id, card_id, title, format, body, attachment_refs)
      VALUES ('card-ref-report', ${cardId}, 'HTML 보고', 'html', ${`<img src="${legacyUrl("report.png")}">`},
        ${harness.sql.json([{ attachment_id: "asset-report", legacy_url: legacyUrl("report.png") }])}::jsonb)
    `;
    await harness.sql`
      INSERT INTO card_comments (id, card_id, author_kind, kind, body, attachment_refs)
      VALUES
        ('card-ref-comment', ${cardId}, 'user', 'comment', ${`커멘트 ![첨부](${legacyUrl("comment.png")})`},
          ${harness.sql.json([{ attachment_id: "asset-comment", legacy_url: legacyUrl("comment.png") }])}::jsonb),
        ('card-ref-note', ${cardId}, 'agent', 'note', ${`노트 ![첨부](${legacyUrl("note.png")})`},
          ${harness.sql.json([{ attachment_id: "asset-note", legacy_url: legacyUrl("note.png") }])}::jsonb)
    `;
    await harness.sql`
      INSERT INTO attachment_legacy_aliases (node_id, normalized_path, asset_id, original_path, availability)
      VALUES ('node-a', 'request.png', 'asset-shared', 'request.png', 'resolved')
    `;
  }, 60_000);

  afterAll(async () => await harness?.cleanup());

  it("reads each stored ref only through its own card for permitted users and returns the asset bytes", async () => {
    const service = await createLiveTestAttachmentService(harness.liveSql, {
      "reader@example.com": ["card-ref-folder"], "outsider@example.com": ["card-ref-other-folder"],
    });
    const reader: AttachmentReadActor = { kind: "user", email: "reader@example.com" };
    const outsider: AttachmentReadActor = { kind: "user", email: "outsider@example.com" };
    const read = (actor: AttachmentReadActor, asset: string, id: string) =>
      service.content(actor, asset, { type: "card", id }, { method: "GET" });

    for (const asset of ["asset-shared", "asset-report", "asset-comment", "asset-note"]) {
      const response = await read(reader, asset, cardId);
      expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3]);
      await expect(read(outsider, asset, cardId)).rejects.toMatchObject({ statusCode: 403 });
      await expect(read(reader, asset, otherCardId)).rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED", statusCode: 403 });
    }
    await expect(read(reader, "asset-unlinked", cardId)).rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED", statusCode: 403 });

    await harness.sql`DELETE FROM sessions WHERE session_id='card-ref-producer'`;
    const afterProducerGone = await read(reader, "asset-shared", cardId);
    expect([...new Uint8Array(await afterProducerGone.arrayBuffer())]).toEqual([1, 2, 3]);
    await expect(read(outsider, "asset-shared", cardId)).rejects.toMatchObject({ statusCode: 403 });
  });

  it("keeps the migrated JSONB shapes and original bodies readable", async () => {
    const card = (await harness.sql<{
      version: number; request: string; attachments: unknown; refs_kind: string; evidence: unknown;
    }[]>`
      SELECT version, request, attachments, jsonb_typeof(attachment_refs) AS refs_kind,
        items->0->'evidence' AS evidence
      FROM cards WHERE id=${cardId}
    `)[0]!;
    expect(card.refs_kind).toBe("array");
    expect(card.attachments).toEqual([{ nodeId: "node-a", path: "structured.png", name: "structured.png" }]);
    expect(card.evidence).toEqual([{ type: "image", label: "현재 증거", attachment_id: "asset-shared" }]);
    const kinds = await harness.sql<{ kind: string }[]>`
      SELECT jsonb_typeof(attachment_refs) AS kind FROM card_reports WHERE card_id=${cardId}
      UNION ALL SELECT jsonb_typeof(attachment_refs) FROM card_comments WHERE card_id=${cardId}
    `;
    expect(kinds.map((row) => row.kind)).toEqual(["array", "array", "array"]);
  });
});
