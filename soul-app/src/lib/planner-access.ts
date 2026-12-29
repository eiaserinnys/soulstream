import type { PlannerFolder } from '../api/plannerTypes';
import type { Catalog, Folder } from '../api/types';

export function canEditFolder(levels: Catalog['folderLevels'], id: string) {
  if (levels == null) return true;
  return levels[id] === 'edit' || levels[id] === 'manage';
}

export function canManageFolder(levels: Catalog['folderLevels'], id: string) {
  return levels == null || levels[id] === 'manage';
}

export function isRegularFolder(folder: Folder) {
  return canStarFolder(folder.id) && (!folder.kind || folder.kind === 'normal');
}

export function canCreateAtRoot(level: Catalog['folderRootLevel']) {
  return level == null || level === 'edit' || level === 'manage';
}

export function canStarFolder(id: string) {
  return id !== 'claude' && id !== 'llm';
}

export function canCreateChild(levels: Catalog['folderLevels'], folder: Folder) {
  return folder.kind !== 'people_root' && canEditFolder(levels, folder.id);
}

export function canAnchorSession(page: Pick<PlannerFolder, 'canOpenPage' | 'canEditPage'>) {
  return page.canOpenPage !== false && page.canEditPage !== false;
}

export function canEditProject(levels: Catalog['folderLevels'], folder: Folder) {
  return isRegularFolder(folder) && canEditFolder(levels, folder.id);
}
