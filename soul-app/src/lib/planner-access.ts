import type { Catalog, Folder } from '../api/types';

export function canEditFolder(levels: Catalog['folderLevels'], id: string | null) {
  // Root creation and root moves retain the existing behavior pending the server decision.
  if (id === null) return canCreateAtRoot();
  if (levels == null) return true;
  return levels[id] === 'edit' || levels[id] === 'manage';
}

export function canManageFolder(levels: Catalog['folderLevels'], id: string) {
  return levels == null || levels[id] === 'manage';
}

export function isRegularFolder(folder: Folder) {
  return canStarFolder(folder.id) && (!folder.kind || folder.kind === 'normal');
}

export function canCreateAtRoot() {
  return true;
}

export function canStarFolder(id: string) {
  return id !== 'claude' && id !== 'llm';
}

export function canCreateChild(levels: Catalog['folderLevels'], folder: Folder) {
  return folder.kind !== 'people_root' && canEditFolder(levels, folder.id);
}
