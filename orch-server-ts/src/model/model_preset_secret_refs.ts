import { SECRET_NAME_PATTERN } from "../mcp_central/secret_refs.js";
import { knownModelPresets, type ModelCatalogSource } from "./model_catalog_source.js";

export type ModelPresetSecretReference = {
  readonly presetId: string;
  readonly secretName: string;
};

const WHOLE_SECRET_VALUE = /^\{\{secret:([^}]*)\}\}$/;

/** 프리셋 env 가운데 값 전체가 `{{secret:이름}}`인 참조만 센다. */
export function modelPresetSecretReferences(
  source: ModelCatalogSource | undefined,
): ModelPresetSecretReference[] {
  return configuredPresets(source).flatMap((preset) =>
    Object.values(preset.env ?? {}).flatMap((value) => {
      const secretName = WHOLE_SECRET_VALUE.exec(value)?.[1];
      return secretName !== undefined && SECRET_NAME_PATTERN.test(secretName)
        ? [{ presetId: preset.id, secretName }]
        : [];
    }));
}

/** 카탈로그가 아직 설정되지 않은 설치에는 프리셋 참조가 없다. */
function configuredPresets(source: ModelCatalogSource | undefined) {
  try {
    return source ? knownModelPresets(source) : [];
  } catch {
    return [];
  }
}
