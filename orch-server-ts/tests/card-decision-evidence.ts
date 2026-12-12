import { hasUserInputAfterLastReplyTx } from '../src/cards/control_plane/card_item_store.js';
import type { CardMachineWorld } from './card-machine-world.js';
import { createFolderContentSqlAdapter } from '../src/board/folder_content_sql.js';

/** Raw boundary reads only. No decision facts, permission or write policy lives here. */
export async function collectDecisionReads(world: CardMachineWorld, command: Record<string, any>, cardId?: string, transactionSql?: any) {
  const sql = transactionSql ?? world.h.sql;
  const adapter = transactionSql ?? createFolderContentSqlAdapter(world.h.liveSql);
  const ids = [...new Set([cardId, command.targetCardId, ...(command.sourceCardIds ?? []), ...(command.cardIds ?? [])].filter(Boolean))];
  return {
    userInputAfterLastReply: cardId ? await hasUserInputAfterLastReplyTx(adapter, cardId) : false,
    executionStatusChanged: command.requestId && cardId ? (await sql`SELECT c.status_changed_at>r.updated_at AS changed FROM cards c
      JOIN card_execution_requests r ON r.card_id=c.id WHERE c.id=${cardId} AND r.id=${command.requestId} AND r.session_id=${command.sessionId}`)[0]?.changed === true : false,
    // Includes prospective owner, creator, caller and other occupied sessions.
    sessions: await sql`SELECT * FROM sessions ORDER BY session_id COLLATE "C"`,
    cards: await sql`SELECT * FROM cards ORDER BY number,id`,
    folders: await sql`SELECT * FROM folders ORDER BY id`,
    comments: await sql`SELECT * FROM card_comments WHERE card_id=ANY(${ids}::text[]) ORDER BY created_at,id`,
    operations: await sql`SELECT * FROM folder_operations WHERE target_id=ANY(${ids}::text[]) ORDER BY created_at,id`,
    assets: await sql`SELECT * FROM file_assets ORDER BY id`,
    participantRequests: await sql`SELECT * FROM card_execution_requests WHERE card_id=ANY(${ids}::text[]) ORDER BY created_at,id`,
  };
}
