import type { CatalogFolder } from "../shared/types";

export function getChildFolders(
  folders: readonly CatalogFolder[],
  parentFolderId: string | null,
): CatalogFolder[] {
  const ids = new Set(folders.map(folder => folder.id));
  return folders
    .filter(folder => parentFolderId === null
      ? !folder.parentFolderId || !ids.has(folder.parentFolderId)
      : folder.parentFolderId === parentFolderId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export function getFolderBreadcrumbs(
  folders: readonly CatalogFolder[],
  folderId: string | null,
): CatalogFolder[] {
  if (!folderId) return [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const path: CatalogFolder[] = [];
  const seen = new Set<string>();
  let current = byId.get(folderId);
  while (current && !seen.has(current.id)) {
    path.push(current);
    seen.add(current.id);
    current = current.parentFolderId ? byId.get(current.parentFolderId) : undefined;
  }
  return path.reverse();
}
