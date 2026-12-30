import { confirmMoveAccessLoss, findMoveAccessLoss } from "./move_access_loss.js";
import type { FolderPolicy } from "../board/folder_policy.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import type { SessionFolderMoveService } from "../session/session_folder_move_service.js";
import { CustomViewProjectionRepository } from "./custom_view_repository.js";
import { FolderContentRepository } from "./folder_content_repository.js";
import { FolderContentSqlResolver } from "./folder_content_sql.js";
import { toCatalogBoardItemRow, type BoardItemDbRow } from "./folder_content_serialization.js";
import type { MarkdownDocumentService } from "./markdown_document_service.js";
import type { CatalogBoardItemRow } from "@soulstream/wire-schema/catalog";
import { recordChange } from "../audit/audit_writer.js";
import { boardAuditActor, type BoardAuditActor } from "../audit/board_audit_actor.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";

async function auditBoardItem(tx: PostgresQuerySql, action: string, row: BoardItemDbRow, origin: BoardAuditActor = { actorSessionId: null }, reason?: string) {
  const item = toCatalogBoardItemRow(row);
  const actor = await boardAuditActor(tx, origin);
  await recordChange(tx, {
    ...actor, action, reason, itemKind: "board_item", itemId: item.id, itemCategory: item.folderId,
    itemTitle: typeof item.metadata?.title === "string" ? item.metadata.title : undefined,
  });
}

export class FlatFolderContentHost {
  readonly reads: FolderContentRepository;
  readonly customViews: CustomViewProjectionRepository;
  private readonly sqlResolver: FolderContentSqlResolver;

  constructor(resolver: LiveDbSqlResolver, readonly documents: MarkdownDocumentService,
    readonly sessions: SessionFolderMoveService,
    private readonly moveFolder: (folderId: string, targetFolderId: string, idempotencyKey: string, actor?: BoardAuditActor, confirmAccessLoss?: boolean) => Promise<void>,
    private readonly notifyMove: (item: CatalogBoardItemRow, previousFolderId: string, sessionIds?: readonly string[]) => Promise<void>) {
    this.reads = new FolderContentRepository(resolver);
    this.customViews = new CustomViewProjectionRepository(resolver);
    this.sqlResolver = new FolderContentSqlResolver(resolver);
  }

  async previewMove(input: { kind: "card" | "session" | "board_item" | "folder" | "document"; ids: string[]; folderId: string | null },
    allows: (folderId: string | null, action: "edit" | "manage") => boolean, viewer?: string) {
    const sql = await this.sqlResolver.resolveSql();
    const { ids, folderId } = input;
    if (!allows(folderId, "edit")) throw Object.assign(new Error("Folder access denied"), { statusCode: 403 });
    const boardItem = input.kind === "board_item" ? await this.reads.getBoardItemById(ids[0]!, viewer) : null;
    const sources = input.kind === "board_item"
      ? boardItem && (boardItem.membershipKind ?? "primary") === "primary"
        ? [{ id: boardItem.id, folder_id: boardItem.folderId, item_type: boardItem.itemType, item_id: boardItem.itemId }]
        : []
      : await sql<{ id: string; folder_id: string | null; item_type: string | null; item_id: string | null }[]>`
      SELECT id, folder_id, NULL AS item_type, NULL AS item_id FROM cards WHERE ${input.kind} = 'card' AND id = ANY(${sql.array(ids)}::text[])
      UNION ALL SELECT session_id, folder_id, 'session', session_id FROM sessions WHERE ${input.kind} = 'session' AND session_id = ANY(${sql.array(ids)}::text[])
        AND (${viewer ?? null}::text IS NULL OR NOT summary_run OR agent_owner_user_id::text = ${viewer ?? null})
      UNION ALL SELECT id, id, 'subfolder', id FROM folders WHERE ${input.kind} = 'folder' AND id = ANY(${sql.array(ids)}::text[])
      UNION ALL SELECT id, folder_id, NULL, NULL FROM markdown_documents WHERE ${input.kind} = 'document' AND id = ANY(${sql.array(ids)}::text[])
    `;
    if (sources.length !== new Set(ids).size) throw Object.assign(new Error("Move item not found"), { statusCode: 404 });
    const reparented = sources.find(source => source.item_type === "subfolder")?.item_id ?? undefined;
    const sessionIds = sources.filter(source => source.item_type === "session").map(source => source.item_id);
    const nested = sessionIds.length ? await sql<{ folder_id: string | null }[]>`
      WITH RECURSIVE tree AS (
        SELECT session_id, folder_id FROM sessions WHERE session_id = ANY(${sql.array(sessionIds)}::text[])
        UNION SELECT child.session_id, child.folder_id FROM sessions child JOIN tree ON child.caller_session_id = tree.session_id
      )
      SELECT folder_id FROM tree UNION SELECT cards.folder_id FROM cards JOIN tree ON cards.assignee_session_id = tree.session_id
    ` : [];
    const folders = [...sources, ...nested].map(source => source.folder_id);
    if (reparented) folders.push(reparented);
    if (folders.some(source => !allows(source, "manage"))) throw Object.assign(new Error("Folder access denied"), { statusCode: 403 });
    const subjects = reparented ? [{ folderId: reparented }] : folders.filter(source => source !== folderId).map(source => ({ folderId: source }));
    return await findMoveAccessLoss(sql, subjects, folderId, reparented);
  }

  async moveBoardItem(boardItemId: string, targetFolderId: string, idempotencyKey: string, policy?: FolderPolicy, actor?: BoardAuditActor, confirmAccessLoss?: boolean): Promise<CatalogBoardItemRow> {
    const item = await this.reads.getBoardItemById(boardItemId);
    if (!item) throw Object.assign(new Error("Board item not found"), { statusCode: 404 });
    if ((item.membershipKind ?? "primary") !== "primary") throw Object.assign(new Error("Only primary membership can be moved"), { statusCode: 422 });
    if (item.itemType === "markdown") return await this.documents.move(item.itemId, targetFolderId, actor, confirmAccessLoss);
    if (item.folderId === targetFolderId) return item;
    let moved: CatalogBoardItemRow;
    let sessionIds: readonly string[] | undefined;
    if (item.itemType === "session") {
      const result = await this.sessions.moveSessionsToFolder([item.itemId], targetFolderId, policy, actor, confirmAccessLoss);
      sessionIds = result.sessionIds;
      moved = { ...item, folderId: targetFolderId };
    } else if (item.itemType === "subfolder") {
      await this.moveFolder(item.itemId, targetFolderId, idempotencyKey, actor, confirmAccessLoss);
      moved = { ...item, folderId: targetFolderId };
    } else if (item.itemType === "asset" || item.itemType === "custom_view") {
      const sql = await this.sqlResolver.resolveSql();
      moved = await sql.begin(async tx => {
        const [source] = await tx<{ folder_id: string }[]>`SELECT folder_id FROM board_items WHERE id = ${item.id} FOR UPDATE`;
        if (!source) throw Object.assign(new Error("Board item not found"), { statusCode: 404 });
        if (policy && !policy.allows(source.folder_id, "manage")) {
          throw Object.assign(new Error("Folder access denied"), { statusCode: 403 });
        }
        const reason = await confirmMoveAccessLoss(tx, [{ folderId: source.folder_id }], targetFolderId, confirmAccessLoss);
        const [row] = await tx<readonly BoardItemDbRow[]>`
          UPDATE board_items SET folder_id = ${targetFolderId}, updated_at = NOW() WHERE id = ${item.id} RETURNING *
        `;
        if (!row) throw Object.assign(new Error("Board item not found"), { statusCode: 404 });
        await auditBoardItem(tx, "board_item.move", row, actor ?? (policy ? { actorKind: "user", actorSessionId: null, actorUserId: policy.userId } : undefined), reason);
        return toCatalogBoardItemRow(row);
      });
    } else throw Object.assign(new Error("Board item type is not movable"), { statusCode: 422 });
    await this.notifyMove(moved, item.folderId, sessionIds);
    return moved;
  }

  async upsertCustomViewBoardItem(input: {
    actorSessionId?:string|null;
    folderId: string; boardItemId: string; customViewId: string; title: string; html: string;
    revision: number; x: number; y: number; metadata?: Record<string, unknown>;
  }, auditActor?: BoardAuditActor) {
    const sql = await this.sqlResolver.resolveSql();
    const metadata = { ...input.metadata, title: input.title,
      preview: input.html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180), revision: input.revision };
    return await sql.begin(async tx => {
      const [row] = await tx<readonly BoardItemDbRow[]>`
        INSERT INTO board_items (id, folder_id, item_type, item_id, x, y, metadata, created_by_user_id)
        VALUES (${input.boardItemId}, ${input.folderId}, 'custom_view', ${input.customViewId}, ${input.x}, ${input.y}, ${tx.json(metadata)}::jsonb, COALESCE(${auditActor?.actorUserId ?? null}::uuid, creation_owner(NULL,${input.actorSessionId??null})))
        ON CONFLICT (id) DO UPDATE SET metadata = EXCLUDED.metadata, updated_at = NOW() RETURNING *
      `;
      await auditBoardItem(tx, "board_item.upsert", row!, auditActor ?? { actorKind: input.actorSessionId ? "agent" : "system", actorSessionId: input.actorSessionId ?? null });
      return toCatalogBoardItemRow(row!);
    });
  }

  async removeBoardItem(folderId: string, boardItemId: string, actor?: BoardAuditActor): Promise<void> {
    const sql = await this.sqlResolver.resolveSql();
    await sql.begin(async tx => {
      const [row] = await tx<readonly BoardItemDbRow[]>`
        DELETE FROM board_items WHERE id = ${boardItemId} AND folder_id = ${folderId} RETURNING *
      `;
      if (row) await auditBoardItem(tx, "board_item.delete", row, actor);
    });
  }
}
