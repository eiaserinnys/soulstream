import { confirmMoveAccessLoss } from "../board/move_access_loss.js";
import type { FolderPolicy } from "../board/folder_policy.js";
import { recordChange } from "../audit/audit_writer.js";
import { boardAuditActor } from "../audit/board_audit_actor.js";
import { SessionResourceAccessError } from "./session_resource_access.js";
import { randomUUID } from "node:crypto";
import { applyCardMoveTx } from "../cards/control_plane/card_move.js";
import type { CardRow } from "../cards/control_plane/card_types.js";
import { appendFolderOperation } from "../folders/folder_operation_store.js";
import type { MovedAssignedCard, SessionTreeMoveCommit } from "./session_folder_move_service.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { FolderContentSqlResolver } from "../board/folder_content_sql.js";

export class SessionFolderMoveRepository {
  private readonly sqlResolver: FolderContentSqlResolver;

  constructor(resolver: LiveDbSqlResolver) {
    this.sqlResolver = new FolderContentSqlResolver(resolver);
  }

  async listSessionMoveTree(sessionIds: readonly string[]): Promise<string[]> {
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql<{ session_id: string }[]>`
      WITH RECURSIVE tree AS (
        SELECT session_id FROM sessions WHERE session_id = ANY(${sql.array(sessionIds)}::text[])
        UNION
        SELECT child.session_id FROM sessions child JOIN tree ON child.caller_session_id = tree.session_id
      )
      SELECT session_id FROM tree ORDER BY session_id
    `;
    return rows.map(row => row.session_id);
  }

  async areSessionAssignmentsInFolder(sessionIds: readonly string[], folderId: string | null): Promise<boolean> {
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql<{ unchanged: boolean }[]>`
      SELECT (
        (SELECT COUNT(*) = cardinality(${sql.array(sessionIds)}::text[])
          AND COALESCE(bool_and(folder_id IS NOT DISTINCT FROM ${folderId}), false)
         FROM sessions WHERE session_id = ANY(${sql.array(sessionIds)}::text[]))
        AND NOT EXISTS (
          SELECT 1 FROM cards
          WHERE assignee_session_id = ANY(${sql.array(sessionIds)}::text[])
            AND folder_id IS DISTINCT FROM ${folderId}
        )
      ) AS unchanged
    `;
    return rows[0]!.unchanged;
  }

  async commitSessionMove(input: {
    auditActor?: Parameters<typeof boardAuditActor>[1];
    confirmAccessLoss?: boolean;
    sessionId: string;
    policy?: FolderPolicy;
    sessionIds: readonly string[];
    folderId: string | null;
  }): Promise<SessionTreeMoveCommit> {
    const sql = await this.sqlResolver.resolveSql();
    return await sql.begin(async (transaction) => {
      const sessions = await transaction<{session_id:string;folder_id:string|null;display_name:string|null;pas_kind:string|null}[]>`
        SELECT session_id, folder_id, display_name, pas_kind FROM sessions WHERE session_id = ANY(${transaction.array(input.sessionIds)}::text[])
        ORDER BY session_id FOR NO KEY UPDATE
      `;
      if (sessions.some(row => row.pas_kind === "main" && row.folder_id !== input.folderId))
        throw new SessionResourceAccessError("MAIN_PAS_HOME", "A main PAS must stay in its person's home", 409);
      const cards = await transaction<CardRow[]>`
        SELECT * FROM cards WHERE assignee_session_id = ANY(${transaction.array(input.sessionIds)}::text[])
        ORDER BY id FOR UPDATE
      `;
      // Check the locked source rows before the first assignment or card write.
      const { policy } = input;
      if (policy && (!policy.allows(input.folderId, "edit") ||
          sessions.some(row => !policy.allows(row.folder_id, "manage")) ||
          cards.some(row => !policy.allows(row.folder_id, "manage")))) {
        throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Folder access denied", 403);
      }
      if (cards.length && input.folderId === null) {
        throw Object.assign(new Error("Assigned cards require a destination folder"), { statusCode: 422 });
      }
      const subjects = [...sessions, ...cards].filter(row => row.folder_id !== input.folderId)
        .map(row => ({ folderId: row.folder_id }));
      const reason = await confirmMoveAccessLoss(transaction, subjects, input.folderId, input.confirmAccessLoss);
      for (const sessionId of input.sessionIds) {
        await transaction`SELECT session_assign_folder(${sessionId}, ${input.folderId})`;
      }
      const actor = await boardAuditActor(transaction, input.auditActor ?? {
        actorKind: policy ? "user" : "system", actorSessionId: null, actorUserId: policy?.userId,
      });
      for (const session of sessions) {
        if (session.folder_id === input.folderId) continue;
        await recordChange(transaction, {
          ...actor, reason, action: "session.move", itemKind: "session", itemId: session.session_id,
          itemTitle: session.display_name ?? undefined, itemCategory: input.folderId ?? undefined,
        });
      }
      const movedCards: MovedAssignedCard[] = [];
      for (const card of cards) {
        if (card.folder_id === input.folderId) continue;
        await applyCardMoveTx(transaction, card, input.folderId!, null, { actorSessionId: null }, null);
        await appendFolderOperation(transaction, {
          id: randomUUID(), folderId: card.folder_id, targetKind: "card", targetId: card.id,
          operationType: "move_card", actorKind: "system", actorEventId: null,
          payload: { folder_id: input.folderId, after_card_id: null },
          reason: "Session tree folder move",
          auditReason: reason,
        });
        movedCards.push({ cardId: card.id, sourceFolderId: card.folder_id, folderId: input.folderId! });
      }
      return {cards:movedCards,folderIds:[...new Set([
        ...sessions.map(session=>session.folder_id),input.folderId,
        ...movedCards.map(card=>card.sourceFolderId),
      ].filter((id):id is string=>id!==null))]};
    });
  }

}
