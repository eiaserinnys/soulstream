import { attachmentScopeFromRegistrationScope, type AttachmentReadRepository } from "../attachments/attachment_read_service.js";
import {
  type WorkerAttachmentDelivery,
  type WorkerAttachmentSession,
} from "../attachments/worker_attachment_access.js";
import type { LiveDbSqlResolver } from "./live_db_sql.js";
import { createLiveAttachmentReadRepository } from "./live_attachment_read_repository.js";
import { anyStringOrNull } from "../http/input_helpers.js";

export type LiveWorkerAttachmentRepository = AttachmentReadRepository & {
  readonly isProducedByCard: (cardId: string, attachmentId: string) => Promise<boolean>;
  readonly findSession: (id: string) => Promise<WorkerAttachmentSession | null>;
  readonly findDelivery: (id: string) => Promise<WorkerAttachmentDelivery | null>;
};

export function createLiveWorkerAttachmentRepository(
  sqlResolver: LiveDbSqlResolver,
): LiveWorkerAttachmentRepository {
  const attachments = createLiveAttachmentReadRepository(sqlResolver);
  return {
    ...attachments,
    async isProducedByCard(cardId, attachmentId) {
      const sql = await sqlResolver.resolveSql();
      const [row] = await sql`
        SELECT a.owner_kind, a.owner_key, a.source_session_id, a.registration_scope, a.upload_status,
               EXISTS (SELECT 1 FROM sessions s
                       WHERE s.session_id = a.owner_key AND s.card_id = ${cardId}) AS member,
               EXISTS (SELECT 1 FROM cards c
                       WHERE c.assignee_session_id = a.owner_key AND c.id = ${cardId}) AS assignee
        FROM file_assets a
        WHERE a.id = ${attachmentId} AND a.storage_purpose = 'attachment'
          AND a.garbage_collected_at IS NULL
      `;
      if (!row || row.upload_status !== "committed" || row.owner_kind !== "agent_session") return false;
      if (row.source_session_id !== null && row.source_session_id !== row.owner_key) return false;
      if (row.member !== true && row.assignee !== true) return false;
      if (row.registration_scope === null) return true;
      const scope = attachmentScopeFromRegistrationScope(row.registration_scope);
      return scope?.type === "card" && scope.id === cardId;
    },
    async findSession(id) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT s.node_id, s.card_id, c.id AS assignee_card_id
        FROM sessions s
        LEFT JOIN cards c ON c.assignee_session_id = s.session_id
        WHERE s.session_id = ${id}
      `;
      if (rows.length === 0) return null;
      const first = rows[0]!;
      return {
        nodeId: requiredRowString(first.node_id),
        cardId: anyStringOrNull(first.card_id),
        assigneeCardIds: rows.flatMap((row) => {
          const cardId = anyStringOrNull(row.assignee_card_id);
          return cardId === null ? [] : [cardId];
        }),
      };
    },
    async findDelivery(id) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT target_session_id, payload
        FROM session_deliveries
        WHERE delivery_id = ${id}
        LIMIT 1
      `;
      if (rows.length === 0) return null;
      return {
        targetSessionId: anyStringOrNull(rows[0]!.target_session_id),
        attachmentIds: attachmentIdsFromPayload(rows[0]!.payload),
      };
    },
  };
}

function attachmentIdsFromPayload(value: unknown): readonly string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const attachmentIds = (value as Record<string, unknown>).attachment_ids;
  return Array.isArray(attachmentIds) && attachmentIds.every((id) => typeof id === "string")
    ? attachmentIds
    : [];
}

function requiredRowString(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid worker attachment database row");
  return value;
}
