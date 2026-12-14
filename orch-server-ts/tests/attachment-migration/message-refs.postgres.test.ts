// 이전이 끝난 뒤의 이벤트 DB 모양을 직접 심는다. 모양의 출처는 이전 도구 backfill_message_refs.ts가
// 삭제 전 main(d34ca69093d1c0689400003fde6bfb53ce3976f6)에서 쓰던 값이다.
//  - events.payload.attachment_ids: 기존 ID에 이전으로 확인된 자산 ID를 덧붙인 JSONB 배열
//  - events.payload.attachment_count: 고유 ID 수 + 고유 옛 경로 수 - ID에 묶인 경로 수
//  - 그 밖의 payload 키와 searchable_text는 바꾸지 않는다
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLiveAttachmentReadRepository } from "../../src/runtime/live_attachment_read_repository.js";
import { readLiveSessionEventAttachments } from "../../src/runtime/live_session_event_attachments.js";
import { createLiveDbSqlResolver } from "../../src/runtime/live_db_sql.js";
import type { AttachmentReadActor } from "../../src/attachments/attachment_read_service.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "../page/page_postgres_harness.js";
import { createLiveTestAttachmentService } from "./live_attachment_access_fixture.js";

const eventTypes = ["user_message", "intervention_sent", "complete", "assistant_message"] as const;
const existingDescriptor = {
  attachment_id: "existing-asset", name: "existing.png", mime_type: "image/png", byte_size: 3,
  checksum_sha256: null, width: null, height: null, preview_kind: "image", preview_mime_type: "image/png",
};

describe("migrated message attachment refs PostgreSQL read contract", () => {
  let harness: PagePostgresHarness;

  beforeAll(async () => {
    harness = await createPagePostgresHarness({ currentSchema: true });
    await harness.sql`INSERT INTO folders (id, name) VALUES
      ('message-ref-folder', '메시지 첨부 권한'), ('message-ref-other-folder', '다른 권한 폴더')`;
    await harness.sql`
      INSERT INTO file_assets (
        id, storage_key, storage_purpose, storage_endpoint, storage_bucket,
        original_name, mime_type, byte_size, upload_status
      ) VALUES
        ('existing-asset', 'private/existing-asset', 'attachment',
          'https://r2.example.test', 'private-attachments', 'existing.png', 'image/png', 3, 'committed'),
        ('message-ref-asset', 'private/message-ref-asset', 'attachment',
          'https://r2.example.test', 'private-attachments', 'a.png', 'image/png', 4, 'committed')
    `;
    await harness.sql`
      INSERT INTO attachment_legacy_aliases (node_id, normalized_path, asset_id, original_path, availability)
      VALUES ('node-a', '/legacy/a.png', 'message-ref-asset', '/legacy/a.png', 'resolved')
    `;
  }, 60_000);

  afterAll(async () => await harness?.cleanup());

  it.each(eventTypes)("exposes the migrated ID ref of %s only through its own session", async (eventType) => {
    const eventId = 41 + eventTypes.indexOf(eventType);
    const sessionA = `message-ref-session-a-${eventType}`;
    const sessionB = `message-ref-session-b-${eventType}`;
    const base = {
      text: "unchanged text", attachments: ["/legacy/a.png"], timestamp: "2026-10-17T00:00:00.000Z",
      caller_info: { source: "browser" },
    };
    const migrated = { ...base, attachment_ids: ["existing-asset", "message-ref-asset"], attachment_count: 3 };
    const unmigrated = { ...base, attachment_ids: ["existing-asset"], attachment_count: 2 };
    await harness.sql`
      INSERT INTO sessions (session_id, node_id, folder_id)
      VALUES (${sessionA}, 'node-a', 'message-ref-folder'), (${sessionB}, 'node-a', 'message-ref-folder')
    `;
    await harness.sql`
      INSERT INTO events (session_id, id, event_type, payload, searchable_text)
      VALUES
        (${sessionA}, ${eventId}, ${eventType}, ${harness.sql.json(migrated)}::jsonb, 'original searchable text'),
        (${sessionB}, ${eventId}, ${eventType}, ${harness.sql.json(unmigrated)}::jsonb, 'other session searchable text')
    `;
    const resolver = createLiveDbSqlResolver({ sql: harness.liveSql });
    const readRepository = createLiveAttachmentReadRepository(resolver);
    const readService = await createLiveTestAttachmentService(harness.liveSql, {
      "reader@example.com": ["message-ref-folder"], "outsider@example.com": ["message-ref-other-folder"],
    });
    const reader: AttachmentReadActor = { kind: "user", email: "reader@example.com" };

    const stored = (await harness.sql<{ payload_kind: string }[]>`
      SELECT jsonb_typeof(payload->'attachment_ids') AS payload_kind
      FROM events WHERE session_id=${sessionA} AND id=${eventId}
    `)[0]!;
    expect(stored.payload_kind).toBe("array");

    await expect(readRepository.getSqlScopeEvidence({ type: "session", id: sessionA }, "message-ref-asset"))
      .resolves.toMatchObject({ hasStoredRef: true });
    await expect(readRepository.getSqlScopeEvidence({ type: "session", id: sessionB }, "message-ref-asset"))
      .resolves.toMatchObject({ hasStoredRef: false });

    const content = await readService.content(reader, "message-ref-asset", { type: "session", id: sessionA }, { method: "GET" });
    expect([...new Uint8Array(await content.arrayBuffer())]).toEqual([1, 2, 3]);
    await expect(readService.content(reader, "message-ref-asset", { type: "session", id: sessionB }, { method: "GET" }))
      .rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED", statusCode: 403 });
    await expect(readService.content({ kind: "user", email: "outsider@example.com" }, "message-ref-asset",
      { type: "session", id: sessionA }, { method: "GET" })).rejects.toMatchObject({ statusCode: 403 });

    await expect(readLiveSessionEventAttachments(resolver, sessionA, eventId)).resolves.toEqual({
      event_id: eventId,
      items: [
        { kind: "asset", descriptor: existingDescriptor, read_context: { type: "session", id: sessionA }, legacy_sources: [] },
        {
          kind: "asset",
          descriptor: { ...existingDescriptor, attachment_id: "message-ref-asset", name: "a.png", byte_size: 4 },
          read_context: { type: "session", id: sessionA },
          legacy_sources: [{ node_id: "node-a", path: "/legacy/a.png" }],
        },
      ],
    });
    await expect(readLiveSessionEventAttachments(resolver, sessionB, eventId)).resolves.toEqual({
      event_id: eventId,
      items: [
        { kind: "asset", descriptor: existingDescriptor, read_context: { type: "session", id: sessionB }, legacy_sources: [] },
        {
          kind: "legacy", node_id: "node-a", path: "/legacy/a.png", name: "a.png", mime_type: "image/png",
          byte_size: null, availability: "unresolved", read_context: { type: "session", id: sessionB },
        },
      ],
    });
  });
});
