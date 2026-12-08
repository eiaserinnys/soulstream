import type { DiscoveredModel, ModelCatalogPayload } from '../../../packages/wire-schema/src/model_catalog_document';
import type { ApiRequestContext } from './clientCore';

const MODEL_CATALOG_PATH = '/api/admin/settings/model-catalog';

/** 앱은 모델 카탈로그를 읽기만 한다. */
export function createModelCatalogEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  return {
    getModelCatalog: (): Promise<ModelCatalogPayload> =>
      authFetch(`${base}${MODEL_CATALOG_PATH}`).then(response => readJson(response, 'getModelCatalog')),
    listDiscoveredModels: (): Promise<{ models: DiscoveredModel[] }> =>
      authFetch(`${base}${MODEL_CATALOG_PATH}/discovered`).then(response => readJson(response, 'listDiscoveredModels')),
  };
}
