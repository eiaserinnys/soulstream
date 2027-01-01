import type { BoardItemRouteProvider } from "../board/board_item_routes.js";
import { FolderContentRepository } from "../board/folder_content_repository.js";
import type { LiveDbSqlResolver } from "./live_db_sql.js";
import type { LiveFolderProvider } from "./live_folder_route_provider.js";

export function createLiveBoardItemRouteProvider(
  sqlResolver: LiveDbSqlResolver,
  folderProvider: LiveFolderProvider,
): BoardItemRouteProvider {
  const boardItems = new FolderContentRepository(sqlResolver);
  return {
    listFolders: folderProvider.listFolders,
    async listBoardItems(query, viewer) {
      if ("folderId" in query) return (await boardItems.getBoardItemsByFolder(query.folderId, viewer)).map(item => ({ ...item }));
      const item = await boardItems.getPrimarySessionBoardItem(query.sessionId, viewer);
      return item ? [{ ...item }] : [];
    },
    async getBoardItemById(id, viewer) {
      const item = await boardItems.getBoardItemById(id, viewer);
      return item ? { ...item } : null;
    },
    async getPrimarySessionBoardItem(sessionId) {
      const item = await boardItems.getPrimarySessionBoardItem(sessionId);
      return item ? { ...item } : null;
    },
    async getCatalogSnapshot() {
      return { folders: await folderProvider.listFolders(), boardItems: (await boardItems.getBoardItems()).map(item => ({ ...item })) };
    },
  };
}
