import { isSystemFolderId, useDashboardStore, type CatalogState } from "@seosoyoung/soul-ui";

type Levels = CatalogState["folderLevels"];
const ranks = { view: 0, use: 1, edit: 2, manage: 3 };

export function folderRights(levels: Levels, id: string) {
  const level = levels?.[id];
  const rank = levels == null ? ranks.manage : level ? ranks[level] : -1;
  return { use: rank >= ranks.use, edit: rank >= ranks.edit, manage: rank >= ranks.manage };
}

export function canEditRoot(level: CatalogState["folderRootLevel"]) {
  return level == null || level === "edit" || level === "manage";
}

export function isRootCreateShortcut(event: KeyboardEvent, rootEditable: boolean) {
  return rootEditable && event.key.toLowerCase() === "c" && !event.metaKey && !event.ctrlKey && !event.altKey;
}

export function canReorderFolder(levels: Levels, rootEditable: boolean, id: string, parent?: string | null) {
  return !isSystemFolderId(id) && folderRights(levels, id).manage
    && (parent == null ? rootEditable : folderRights(levels, parent).edit);
}

export function useCanEditRoot() {
  return useDashboardStore(state => canEditRoot(state.catalog?.folderRootLevel));
}

export function useFolderLevels() {
  return useDashboardStore(state => state.catalog?.folderLevels);
}
export function dashboardAccess(user?: { canUsePlanner?: boolean; isAdmin?: boolean; canManageAccounts?: boolean } | null) {
  return {
    showPlanner: user?.canUsePlanner === true,
    assistantAdmin: user?.isAdmin === true || user?.canManageAccounts === true,
  };
}
export async function reloadFolderAccess(signal?: AbortSignal) {
  const response = await fetch("/api/folders?sessions=false", { signal });
  if (!response.ok) throw new Error("Folder catalog refresh failed");
  const { folders, homeFolderId, folderLevels, folderRootLevel } = await response.json();
  const store = useDashboardStore.getState();
  if (!signal?.aborted && store.catalog && Array.isArray(folders)) {
    store.setCatalog({ ...store.catalog, folders, homeFolderId, folderLevels, folderRootLevel });
  }
}

/** Keep the original translated refusal if the recovery read also fails. */
export async function refreshRejectedFolder() {
  if (useDashboardStore.getState().catalog?.folderLevels === undefined) return;
  await reloadFolderAccess().catch(error => console.warn("Folder refresh failed", error));
}
