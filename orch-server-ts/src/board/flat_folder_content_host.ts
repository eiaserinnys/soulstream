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

async function auditBoardItem(tx: PostgresQuerySql, action: string, row: BoardItemDbRow, origin: BoardAuditActor = { actorSessionId: null }) {
  const item = toCatalogBoardItemRow(row);
  const actor = await boardAuditActor(tx, origin);
  await recordChange(tx, {
    ...actor, action, itemKind: "board_item", itemId: item.id, itemCategory: item.folderId,
    itemTitle: typeof item.metadata?.title === "string" ? item.metadata.title : undefined,
  });
}

export class FlatFolderContentHost {
  readonly reads: FolderContentRepository;
  readonly customViews: CustomViewProjectionRepository;
  private readonly sqlResolver: FolderContentSqlResolver;

  constructor(resolver: LiveDbSqlResolver, readonly documents: MarkdownDocumentService,
    readonly sessions: SessionFolderMoveService,
    private readonly moveFolder: (folderId: string, targetFolderId: string, idempotencyKey: string, actor?: BoardAuditActor) => Promise<void>,
    private readonly notifyMove: (item: CatalogBoardItemRow, previousFolderId: string, sessionIds?: readonly string[]) => Promise<void>) {
    this.reads = new FolderContentRepository(resolver);
    this.customViews = new CustomViewProjectionRepository(resolver);
    this.sqlResolver = new FolderContentSqlResolver(resolver);
  }

  async moveBoardItem(boardItemId: string, targetFolderId: string, idempotencyKey: string, policy?: FolderPolicy, actor?: BoardAuditActor): Promise<CatalogBoardItemRow> {
    const item = await this.reads.getBoardItemById(boardItemId);
    if (!item) throw Object.assign(new Error("Board item not found"), { statusCode: 404 });
    if ((item.membershipKind ?? "primary") !== "primary") throw Object.assign(new Error("Only primary membership can be moved"), { statusCode: 422 });
    if (item.itemType === "markdown") return await this.documents.move(item.itemId, targetFolderId, actor);
    if (item.folderId === targetFolderId) return item;
    let moved: CatalogBoardItemRow;
    let sessionIds: readonly string[] | undefined;
    if (item.itemType === "session") {
      const result = await this.sessions.moveSessionsToFolder([item.itemId], targetFolderId, policy, actor);
      sessionIds = result.sessionIds;
      moved = { ...item, folderId: targetFolderId };
    } else if (item.itemType === "subfolder") {
      await this.moveFolder(item.itemId, targetFolderId, idempotencyKey, actor);
      moved = { ...item, folderId: targetFolderId };
    } else if (item.itemType === "asset" || item.itemType === "custom_view") {
      const sql = await this.sqlResolver.resolveSql();
      moved = await sql.begin(async tx => {
        const [row] = await tx<readonly BoardItemDbRow[]>`
          UPDATE board_items SET folder_id = ${targetFolderId}, updated_at = NOW() WHERE id = ${item.id} RETURNING *
        `;
        if (!row) throw Object.assign(new Error("Board item not found"), { statusCode: 404 });
        await auditBoardItem(tx, "board_item.move", row, actor ?? (policy ? { actorKind: "user", actorSessionId: null, actorUserId: policy.userId } : undefined));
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
  }) {
    const sql = await this.sqlResolver.resolveSql();
    const metadata = { ...input.metadata, title: input.title,
      preview: input.html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180), revision: input.revision };
    return await sql.begin(async tx => {
      const [row] = await tx<readonly BoardItemDbRow[]>`
        INSERT INTO board_items (id, folder_id, item_type, item_id, x, y, metadata, created_by_user_id)
        VALUES (${input.boardItemId}, ${input.folderId}, 'custom_view', ${input.customViewId}, ${input.x}, ${input.y}, ${tx.json(metadata)}::jsonb, creation_owner(NULL,${input.actorSessionId??null}))
        ON CONFLICT (id) DO UPDATE SET metadata = EXCLUDED.metadata, updated_at = NOW() RETURNING *
      `;
      await auditBoardItem(tx, "board_item.upsert", row!, { actorKind: input.actorSessionId ? "agent" : "system", actorSessionId: input.actorSessionId ?? null });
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
