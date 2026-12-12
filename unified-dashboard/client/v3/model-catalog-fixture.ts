/**
 * 검수 창의 설정 창 「모델 카탈로그」 탭 견본. 저장은 이 전송 안에서만 일어난다.
 * `modelCatalog`: file(기본), settings, empty, loading, failure, no-aliases, aliases-long. `modelCatalogSave`: success(기본), conflict, invalid, invalid-alias.
 */
const longToken = "model-a-".repeat(24);

const sampleDocument = () => ({
  schema_version: 1,
  groups: ["group-a"],
  presets: [
    {
      id: "preset-a", label: "Preset A", backend: "claude", model: "model-a", provider: "provider-a", group: "group-a",
      supported_efforts: ["low", "medium", "high"], default_effort: "medium", trusted_execution: true, context_window: 200000,
    },
    { id: "preset-b", label: `아주 긴 프리셋 이름 ${"가상 모델 ".repeat(12).trim()}`, backend: "codex", model: longToken },
    ...["c", "d", "e", "f", "g", "h"].map(suffix => ({ id: `preset-${suffix}`, label: `Preset ${suffix.toUpperCase()}`, backend: "claude", model: "model-a" })),
  ],
  models: [
    { provider: "provider-a", model: "model-a", aliases: [], display_name: "Model A", rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 } },
    { provider: "provider-a", model: longToken, aliases: [], rates: null, source: `https://prices.example.invalid/${longToken}` },
  ],
  price_snapshot: {
    price_version: "price-a", rate_compatible_price_versions: [], as_of: "2026-01-01", checked_at: "2026-01-01",
    currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [],
  },
  persistent_defaults: { model_preset: "preset-a", fallback_models: [] },
  task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" }, instruction_extraction: { model_preset: "preset-a" } },
  provider_model_prefixes: [{ prefix: "model-", provider: "provider-a" }],
  preset_aliases: [
    { id: "family-a", target: "preset-a", label: "Family A" },
    { id: "family-b", target: "preset-c", label: "Family B" },
    { id: "family-c", target: "preset-d", label: "Family C" },
    { id: "family-d", target: "preset-b", label: "Family D" },
  ],
});

const withoutAliases = () => {
  const { preset_aliases: _aliases, ...rest } = sampleDocument();
  return rest;
};

const longAliasDocument = () => ({
  ...sampleDocument(),
  preset_aliases: [
    { id: `family-${"long-".repeat(24)}end`, target: "preset-b", label: `아주 긴 패밀리 이름 ${"가상 모델 ".repeat(12).trim()}` },
    { id: "family-a", target: "preset-a", label: "Family A" },
    { id: "family-c", target: "preset-c", label: "Family C" },
  ],
});

const errorResponse = (status: number, code: string, message: string, issues: Array<{ path: string[]; message: string }> = []) =>
  Response.json({ detail: { error: { code, message, issues } } }, { status });

export function createModelCatalogFixture(search: string): typeof fetch {
  const query = new URLSearchParams(search);
  const state = query.get("modelCatalog") ?? "file";
  const save = query.get("modelCatalogSave") ?? "success";
  let discoveryFailed = false;
  let current: { value: unknown; version: number } = {
    value: state === "empty" ? null : state === "no-aliases" ? withoutAliases() : state === "aliases-long" ? longAliasDocument() : sampleDocument(),
    version: state === "settings" ? 3 : 0,
  };
  return async (input, init) => {
    if (String(input).endsWith("/discovered")) {
      const discovered = query.get("discovered");
      if (discovered === "failure" || (discovered === "failure-once" && !discoveryFailed)) {
        setTimeout(() => { discoveryFailed = true; }, 0);
        return errorResponse(503, "DISCOVERY_UNAVAILABLE", "Unavailable");
      }
      if (discovered === "long") return Response.json({ models: [{ id: "auto-long", label: `긴 모델 이름 ${"가상 모델 ".repeat(10)}`,
        backend: "codex", model: `${"model-b-".repeat(20)}end`, nodes: ["node-a-long-identifier", "node-b-long-identifier", "node-c", "node-d-long-identifier"] }] });
      return Response.json({ models: discovered === "empty" ? [] : [
        { id: "auto-b", label: "Auto B", backend: "codex", model: "model-b", supported_efforts: ["low", "high"], default_effort: "high", nodes: ["node-a", "node-b"] },
        { id: "auto-c", label: "Auto C", backend: "claude", model: "model-c", nodes: ["node-a"] },
      ] });
    }
    if (init?.method !== "PUT") {
      if (state === "loading") return new Promise<Response>(() => {});
      if (state === "failure") return errorResponse(503, "MODEL_CATALOG_UNAVAILABLE", "모델 카탈로그 저장소에 연결하지 못했습니다.");
      return Response.json(current);
    }
    if (save === "conflict") return errorResponse(409, "MODEL_CATALOG_CONFLICT", "Model catalog changed; reload before saving");
    if (save === "invalid") return errorResponse(422, "MODEL_CATALOG_INVALID", "Invalid model catalog", [
      { path: ["presets", "1", "label"], message: "model preset label required" },
      { path: ["presets", "1", "default_effort"], message: "default_effort requires supported_efforts" },
      { path: ["models", "1", "source"], message: `Unknown source ${longToken}` },
      { path: ["price_snapshot", "currency"], message: "currency is not supported" },
      { path: ["price_snapshot", "sources", "sample"], message: `Unknown source ${longToken}` },
    ]);
    if (save === "invalid-alias") return errorResponse(422, "MODEL_CATALOG_INVALID", "Invalid model catalog", [
      { path: ["preset_aliases", "0", "target"], message: "Preset alias family-a: target \"preset-missing\" is not a model preset id" },
      { path: ["preset_aliases", "1", "id"], message: "Alias id collides with model preset id: preset-c" },
    ]);
    current = { value: JSON.parse(String(init.body)).value, version: current.version + 1 };
    return Response.json(current);
  };
}
