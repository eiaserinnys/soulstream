import type { CatalogBoardItemRow, MarkdownDocumentRow } from "@soulstream/wire-schema/catalog";
import type { BoardMcpStore } from "./board_catalog_types.js";

export interface CatalogFolderContentPort {
  moveSessionsToFolder(sessionIds: readonly string[], folderId: string | null, confirmAccessLoss?: boolean): Promise<{ sessionIds: string[]; didCommit: boolean }>;
  createMarkdownDocument(input: { actorSessionId?:string|null; folderId: string; title: string; body: string; x?: number; y?: number; documentId?: string }):
    Promise<{ document: MarkdownDocumentRow; boardItem: CatalogBoardItemRow }>;
  updateMarkdownDocument(documentId: string, fields: { title?: string; body?: string; append?: string; expectedVersion: number }): Promise<MarkdownDocumentRow | null>;
  deleteMarkdownDocument(documentId: string): Promise<void>;
}

export class CatalogBoardItemService {
  constructor(private readonly db: BoardMcpStore, private readonly host: CatalogFolderContentPort) {}

  async moveSessionsToFolder(sessionIds: readonly string[], folderId: string | null, confirmAccessLoss?: boolean) {
    return await this.host.moveSessionsToFolder(sessionIds, folderId, ...(confirmAccessLoss === undefined ? [] as const : [confirmAccessLoss] as const));
  }

  async createMarkdownDocument(params: { actorSessionId?:string|null; documentId?: string; folderId: string; title: string; body?: string; x?: number; y?: number }) {
    return await this.host.createMarkdownDocument({ ...params, body: params.body ?? "" });
  }

  getMarkdownDocument(documentId: string): Promise<MarkdownDocumentRow | null> {
    return this.db.getMarkdownDocument(documentId);
  }

  async updateMarkdownDocument(documentId: string, fields: { title?: string; body?: string; append?: string; expectedVersion: number }): Promise<MarkdownDocumentRow | null> {
    return await this.host.updateMarkdownDocument(documentId, fields);
  }

  async deleteMarkdownDocument(documentId: string): Promise<void> {
    await this.host.deleteMarkdownDocument(documentId);
  }
}
