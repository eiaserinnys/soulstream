import { useEffect, useRef } from 'react';
import type { ApiClient } from '../api/client';
import { captureAuthScope, isAuthScopeCurrent } from '../lib/auth-scope';
import { useSessionStore } from '../store/sessionStore';
import { usePlannerStore } from '../store/plannerStore';
import { selectPlannerInvalidationKeys } from '../lib/planner-invalidation';

let pending: { generation: string; refresh: number; missing: string } | undefined;

function refreshCatalog(api: ApiClient, refresh: number, missing: string) {
  const scope = captureAuthScope();
  if (pending?.generation === scope.generation && pending.refresh === refresh && pending.missing === missing) return;

  const request = { generation: scope.generation, refresh, missing };
  pending = request;
  void api.getPlannerCatalog().then(({ folderLevels, folderRootLevel, folders }) => {
    if (pending !== request || !isAuthScopeCurrent(scope) || !folders) return;
    const { catalog, setCatalog } = useSessionStore.getState();
    setCatalog({ ...catalog, folders, folderLevels, folderRootLevel });
  }).catch(error => {
    if (pending === request && isAuthScopeCurrent(scope)) console.warn('Planner catalog refresh failed', error);
  }).finally(() => {
    if (pending === request) pending = undefined;
  });
}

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
    refreshCatalog(api, refresh, missing);
  }, [api, missing, refresh]);
  return levels;
}
