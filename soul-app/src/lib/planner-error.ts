import { translate } from '../i18n/appI18n';

export function plannerErrorText(error: unknown, operation: 'change' | 'read' | 'starred' = 'change'): string {
  if (!(error instanceof Error)) return String(error);
  if (!('status' in error)) return error.message;
  if (error.status === 403) {
    return operation === 'change'
      ? translate('app-planner:error.folderPermissionDenied')
      : translate('app-planner:error.readDenied');
  }
  if (operation === 'starred') return translate('app-planner:error.starredLoadFailed');
  return operation === 'read'
    ? translate('app-planner:error.loadFailed')
    : translate('app-planner:error.changeFailed');
}
