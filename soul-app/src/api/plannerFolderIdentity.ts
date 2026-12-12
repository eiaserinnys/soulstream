import { translate } from '../i18n/appI18n';
import type { PlannerFolder } from './plannerTypes';

export function requirePlannerFolderId(folder: Pick<PlannerFolder, 'folderId'>): string {
  if (typeof folder.folderId !== 'string' || folder.folderId.trim().length === 0) {
    throw new Error(translate('app-planner:error.folderIdMissing'));
  }
  return folder.folderId.trim();
}
