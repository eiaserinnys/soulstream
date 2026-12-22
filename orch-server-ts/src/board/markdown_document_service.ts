import { randomUUID } from "node:crypto";
import { recordChange } from "../audit/audit_writer.js";
import { boardAuditActor } from "../audit/board_audit_actor.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";

import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { FolderContentSqlResolver } from "./folder_content_sql.js";
import { toCatalogBoardItemRow, toMarkdownDocumentRow, type BoardItemDbRow, type MarkdownDbRow } from "./folder_content_serialization.js";
import { MarkdownDocumentVersionConflictError, type CatalogBoardItemRow, type MarkdownDocumentRow } from "@soulstream/wire-schema/catalog";

export interface MarkdownMutation {
  documentId: string;
  version: number;
  folderIds: readonly string[];
  boardItems?: readonly CatalogBoardItemRow[];
  deletedBoardItemIds?: readonly string[];
}

type DocumentActor = Parameters<typeof boardAuditActor>[1];

async function auditDocument(tx: PostgresQuerySql, action: string, doc: MarkdownDbRow, actor: DocumentActor) {
  await recordChange(tx, {
    ...(await boardAuditActor(tx, actor)),
    action, itemKind: "markdown_document", itemId: doc.id,
    itemTitle: doc.title, itemCategory: doc.folder_id ?? undefined, itemVersion: Number(doc.version),
  });
}

export class MarkdownDocumentService {
  private readonly resolver: FolderContentSqlResolver;

  constructor(resolver: LiveDbSqlResolver, private readonly notify: (mutation: MarkdownMutation) => Promise<void>) {
    this.resolver = new FolderContentSqlResolver(resolver);
  }

  async create(input: { actorSessionId?:string|null; createdByUserId?: string; auditActor?: DocumentActor; documentId?: string; folderId: string; title: string; body: string; x?: number; y?: number }):
    Promise<{ document: MarkdownDocumentRow; boardItem: CatalogBoardItemRow }> {
    const id = input.documentId ?? randomUUID();
    if (!id.trim() || id.length > 200) throw Object.assign(new Error("Invalid documentId"), { statusCode: 422 });
    const sql = await this.resolver.resolveSql();
    const result = await sql.begin(async tx => {
      const inserted = await tx<readonly MarkdownDbRow[]>`
        INSERT INTO markdown_documents (id, folder_id, title, body, created_by_user_id)
        VALUES (${id}, ${input.folderId}, ${input.title}, ${input.body}, COALESCE(${input.createdByUserId ?? null}::uuid,creation_owner(NULL,${input.actorSessionId??null})))
        ON CONFLICT (id) DO NOTHING RETURNING *
      `;
      const rows = inserted.length ? inserted : await tx<readonly MarkdownDbRow[]>`
        SELECT * FROM markdown_documents WHERE id = ${id} FOR UPDATE
      `;
      const doc = rows[0]!;
      if (doc.folder_id !== input.folderId || doc.title !== input.title || doc.body !== input.body) {
        throw Object.assign(new Error("Document ID already exists with different contents"), { statusCode: 409 });
      }
      if (inserted.length) {
        await tx`
          INSERT INTO board_items (id, folder_id, membership_kind, item_type, item_id, x, y, metadata, created_by_user_id)
          VALUES (${'markdown:' + id}, ${input.folderId}, 'primary', 'markdown', ${id}, 0, 0,
            ${tx.json({ title: input.title, preview: preview(input.body), version: Number(doc.version) })}::jsonb, (SELECT created_by_user_id FROM markdown_documents WHERE id=${id}))
        `;
        await auditDocument(tx, "document.create", doc, input.auditActor ?? {
          actorKind: input.actorSessionId ? "agent" : input.createdByUserId ? "user" : "system",
          actorSessionId: input.actorSessionId ?? null, actorUserId: input.createdByUserId,
        });
      }
      const items = await tx<readonly BoardItemDbRow[]>`
        SELECT * FROM board_items WHERE item_type = 'markdown' AND item_id = ${id}
          AND membership_kind = 'primary' LIMIT 1
      `;
      const document = toMarkdownDocumentRow(doc);
      const boardItem = items[0] ? toCatalogBoardItemRow(items[0]) : {
        id: `markdown:${id}`, folderId: input.folderId, membershipKind: "primary" as const,
        itemType: "markdown" as const, itemId: id, x: 0, y: 0,
        metadata: { title: doc.title, preview: preview(doc.body), version: document.version },
        ...(document.createdAt ? { createdAt: document.createdAt } : {}),
        ...(document.updatedAt ? { updatedAt: document.updatedAt } : {}),
      };
      return { document, boardItem, created: inserted.length > 0 };
    });
    if (result.created) await this.notify({ documentId: id, version: result.document.version, folderIds: [input.folderId], boardItems: [result.boardItem] });
    return { document: result.document, boardItem: result.boardItem };
  }

  async update(id: string, fields: { expectedVersion: number; title?: string; body?: string }, actor: DocumentActor = { actorSessionId: null }): Promise<MarkdownDocumentRow | null> {
    const sql = await this.resolver.resolveSql();
    const result = await sql.begin(async tx => {
      const rows = await tx<readonly MarkdownDbRow[]>`
        UPDATE markdown_documents SET title = COALESCE(${fields.title ?? null}, title),
          body = COALESCE(${fields.body ?? null}, body), version = version + 1, updated_at = NOW()
        WHERE id = ${id} AND version = ${fields.expectedVersion} RETURNING *
      `;
      const doc = rows[0];
      if (!doc) {
        const existing = await tx<readonly { version: number }[]>`SELECT version FROM markdown_documents WHERE id = ${id}`;
        if (existing[0]) throw new MarkdownDocumentVersionConflictError(id, fields.expectedVersion, Number(existing[0].version));
        return null;
      }
      const items = await tx<readonly BoardItemDbRow[]>`
        UPDATE board_items SET metadata = metadata || ${tx.json({ title: doc.title, preview: preview(doc.body), version: Number(doc.version) })}::jsonb,
          updated_at = NOW() WHERE item_type = 'markdown' AND item_id = ${id} RETURNING *
      `;
      await auditDocument(tx, "document.update", doc, actor);
      return { document: toMarkdownDocumentRow(doc), boardItems: items.map(toCatalogBoardItemRow) };
    });
    if (!result) return null;
    await this.notify({ documentId: id, version: result.document.version, folderIds: result.document.folderId ? [result.document.folderId] : [], boardItems: result.boardItems });
    return result.document;
  }

  async delete(id: string, actor: DocumentActor = { actorSessionId: null }): Promise<void> {
    const sql = await this.resolver.resolveSql();
    const result = await sql.begin(async tx => {
      const docs = await tx<readonly MarkdownDbRow[]>`SELECT * FROM markdown_documents WHERE id = ${id} FOR UPDATE`;
      const items = await tx<readonly { id: string }[]>`DELETE FROM board_items WHERE item_type = 'markdown' AND item_id = ${id} RETURNING id`;
      await tx`DELETE FROM markdown_documents WHERE id = ${id}`;
      if (docs[0]) await auditDocument(tx, "document.delete", docs[0], actor);
      return { document: docs[0], ids: items.map(item => item.id) };
    });
    if (result.document) await this.notify({ documentId: id, version: Number(result.document.version), folderIds: result.document.folder_id ? [result.document.folder_id] : [], deletedBoardItemIds: result.ids });
  }

  async move(id: string, folderId: string, actor?: DocumentActor): Promise<CatalogBoardItemRow> {
    const [item] = await this.moveMany([id], folderId, actor);
    return item!;
  }

  async moveMany(ids: readonly string[], folderId: string, actor: DocumentActor = { actorSessionId: null }): Promise<CatalogBoardItemRow[]> {
    const sql = await this.resolver.resolveSql();
    const results = await sql.begin(async tx => {
      const moved: MarkdownMutation[] = [];
      for (const id of [...new Set(ids)].sort()) {
        const docs = await tx<readonly MarkdownDbRow[]>`SELECT * FROM markdown_documents WHERE id = ${id} FOR UPDATE`;
        if (!docs[0]) throw Object.assign(new Error("Document not found"), { statusCode: 404 });
        const references = await tx<readonly { id: string }[]>`
          DELETE FROM board_items WHERE folder_id = ${folderId} AND item_type = 'markdown'
            AND item_id = ${id} AND membership_kind <> 'primary' RETURNING id
        `;
        await tx`UPDATE markdown_documents SET folder_id = ${folderId} WHERE id = ${id}`;
        let items = await tx<readonly BoardItemDbRow[]>`
          UPDATE board_items SET folder_id = ${folderId}, updated_at = NOW()
          WHERE item_type = 'markdown' AND item_id = ${id} AND membership_kind = 'primary' RETURNING *
        `;
        if (!items[0]) {
          items = await tx<readonly BoardItemDbRow[]>`
            INSERT INTO board_items (id, folder_id, membership_kind, item_type, item_id, x, y, metadata, created_by_user_id)
            VALUES (${'markdown:' + id}, ${folderId}, 'primary', 'markdown', ${id}, 0, 0,
              ${tx.json({ title: docs[0].title, preview: preview(docs[0].body), version: Number(docs[0].version) })}::jsonb, (SELECT created_by_user_id FROM markdown_documents WHERE id=${id}))
            RETURNING *
          `;
        }
        const source = docs[0].folder_id;
        if (source !== folderId) await auditDocument(tx, "document.move", { ...docs[0], folder_id: folderId }, actor);
        moved.push({
          documentId: id,
          version: Number(docs[0].version),
          folderIds: source && source !== folderId ? [source, folderId] : [folderId],
          boardItems: [toCatalogBoardItemRow(items[0]!)],
          deletedBoardItemIds: references.map(reference => reference.id),
        });
      }
      return moved;
    });
    for (const result of results) await this.notify(result);
    return results.flatMap(result => result.boardItems ?? []);
  }
}

function preview(body: string): string {
  return body.replace(/\s+/g, " ").trim().slice(0, 180);
}
