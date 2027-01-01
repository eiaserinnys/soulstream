import type {
  CatalogBoardItemRow,
  ListFolderItemsParams,
  ListFolderItemsResult,
  MarkdownDocumentRow,
  CustomViewWithBoardItem,
  CustomViewRecordMutationResult,
} from "@soulstream/wire-schema/catalog";

export type ProjectionActorKind = "agent" | "user" | "system" | "llm";

export interface CreateCustomViewRecordInput {
  id: string;
  boardItemId: string;
  title: string;
  html: string;
  actorKind: ProjectionActorKind;
  actorSessionId: string | null;
  idempotencyKey: string;
}

export interface PatchCustomViewRecordInput {
  customViewId: string;
  boardItemId: string;
  expectedRevision: number;
  html: string;
  title?: string | null;
  actorKind: ProjectionActorKind;
  actorSessionId: string | null;
  idempotencyKey: string;
}

export interface BoardProjectionHost {
  getBoardItems(): Promise<CatalogBoardItemRow[]>;
  getBoardItemsByFolder(
    folderId: string, viewer?: string,
  ): Promise<CatalogBoardItemRow[]>;
  getBoardItemById(boardItemId: string, viewer?: string): Promise<CatalogBoardItemRow | null>;
  getPrimarySessionBoardItem(sessionId: string, viewer?: string): Promise<CatalogBoardItemRow | null>;
  getMarkdownDocumentBoardItem(documentId: string): Promise<CatalogBoardItemRow | null>;
  getBoardItemIdsForSession(sessionId: string): Promise<string[]>;
  listFolderItems(params: ListFolderItemsParams, visibleIds?: readonly string[], viewer?: string): Promise<ListFolderItemsResult>;
  getMarkdownDocument(documentId: string): Promise<MarkdownDocumentRow | null>;
  getCustomView(customViewId: string): Promise<CustomViewWithBoardItem | null>;
  listCustomViews(params: {
    folderId: string;
    includeArchived?: boolean;
    limit?: number;
  }): Promise<CustomViewWithBoardItem[]>;
  createCustomViewRecord(
    input: CreateCustomViewRecordInput,
  ): Promise<CustomViewRecordMutationResult>;
  patchCustomViewRecord(
    input: PatchCustomViewRecordInput,
  ): Promise<CustomViewRecordMutationResult>;

}
