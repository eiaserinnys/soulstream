import type { Translate } from "@soulstream/i18n";
import type { ModelPresetAvailability } from "../lib/model-preset-availability";

export async function fetchNodeModelPresets(
  nodeId: string,
  t: Translate,
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<ModelPresetAvailability[]> {
  const response = await fetchImplementation(
    `/api/nodes/${encodeURIComponent(nodeId)}/model-presets`,
    {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    throw new Error(t("shared.modelPresets.loadFailed", { status: response.status }));
  }
  const payload = await response.json() as {
    model_presets?: ModelPresetAvailability[];
  };
  return payload.model_presets ?? [];
}
