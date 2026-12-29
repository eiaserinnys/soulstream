import { plannerErrorText } from '../lib/planner-error';
import { useEffect, useRef } from 'react';
import type { ApiClient } from '../api/client';
import { captureAuthScope, isAuthScopeCurrent } from '../lib/auth-scope';
import { useSessionStore } from '../store/sessionStore';
import { usePlannerStore } from '../store/plannerStore';
import { selectPlannerInvalidationKeys } from '../lib/planner-invalidation';

export function usePlannerCatalog(api: ApiClient | null) {
  const levels = useSessionStore(state => state.catalog.folderLevels);
  const missing = useSessionStore(state => levels == null ? '' : state.catalog.folders
    .filter(folder => !folder.archived && !levels[folder.id]).map(folder => folder.id).sort().join(','));
  const refresh = usePlannerStore(state => selectPlannerInvalidationKeys(state.invalidation).starred);
  const last = useRef('');
  useEffect(() => {
    if (!api?.getPlannerCatalog) return;
    if (!missing && last.current) {
      last.current = '';
      return;
    }
    last.current = missing;
    const scope = captureAuthScope();
    let cancelled = false;
    api.getPlannerCatalog().then(({ folderLevels, folderRootLevel, folders }) => {
      if (cancelled || !isAuthScopeCurrent(scope) || !folders) return;
      useSessionStore.setState(state => ({ catalog: { ...state.catalog, folders, folderLevels, folderRootLevel } }));
    }).catch(error => {
      if (!cancelled && isAuthScopeCurrent(scope)) usePlannerStore.getState().setError('starred', plannerErrorText(error, 'starred'));
    });
    return () => { cancelled = true; };
  }, [api, missing, refresh]);
  return levels;
}
