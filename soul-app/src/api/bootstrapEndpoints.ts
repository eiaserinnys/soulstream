import type { ApiRequestContext } from './clientCore';
import type { PersistentSessionCreateDefaults, PersistentSessionResource } from './persistentSessionEndpoints';
import type { Catalog, CatalogFolder } from './types';

export interface BootstrapResponse {
  minCacheSchemaVersion: number;
  folders?: Pick<Catalog, 'folderLevels' | 'folderRootLevel'> & { folders: CatalogFolder[] };
  persistentSessions?: {
    sessions: PersistentSessionResource[];
    total: number;
    create_defaults: PersistentSessionCreateDefaults;
  };
}

export function createBootstrapEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  return {
    getBootstrap: async (): Promise<BootstrapResponse | null> => {
      const response = await authFetch(`${base}/api/bootstrap`);
      return response.status === 404 ? null : readJson<BootstrapResponse>(response, 'getBootstrap');
    },
  };
}
