/** @vitest-environment jsdom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import { ModelCatalogSettingsTab } from "./ModelCatalogSettingsTab";
import { clearKeptDraft } from "./model-catalog-draft";

const document_ = {
  schema_version: 1,
  groups: ["group-a"],
  presets: [
    { id: "preset-a", label: "Preset A", backend: "claude", model: "model-a", group: "group-a", env: { KEY_A: "value-a" } },
    { id: "preset-b", label: "Preset B", backend: "codex", model: "model-b" },
  ],
  models: [{ provider: "provider-a", model: "model-a", aliases: [], rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 } }],
  price_snapshot: {
    price_version: "price-a", rate_compatible_price_versions: ["price-older"], as_of: "2025-01-01", checked_at: "2025-01-01",
    currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [],
  },
  persistent_defaults: { model_preset: "preset-a", fallback_models: [] },
  task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" }, instruction_extraction: { model_preset: "preset-a" } },
  provider_model_prefixes: [],
  unlisted_block: { keep: true },
};
const t = createI18n("ko").t;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stub(issues?: unknown[]) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method !== "PUT") return response({ value: document_, version: 3, source: "settings" });
    if (issues) return response({ detail: { error: { code: "MODEL_CATALOG_INVALID", message: "server message", issues } } }, 422);
    return response({ value: JSON.parse(String(init.body)).value, version: 4, source: "settings" });
  });
}

let root: Root;
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function mount(request: ReturnType<typeof stub>) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  flushSync(() => root.render(createElement(I18nextProvider, { i18n: createI18n("ko") }, createElement(ModelCatalogSettingsTab, { request: request as typeof fetch }))));
  await settle();
}
const section = (name: "presets" | "prices") => {
  const found = document.querySelector<HTMLElement>(`[data-catalog-section="${name}"]`);
  expect(found, name).toBeTruthy();
  return found!;
};
const input = (scope: HTMLElement, key: string) => {
  const found = scope.querySelector<HTMLInputElement>(`input[aria-label="${t(`admin.modelCatalog.${key}`)}"]`);
  expect(found, key).toBeTruthy();
  return found!;
};
const click = async (element: HTMLElement) => { flushSync(() => element.click()); await settle(); };
const button = (text: string) => { const found = [...document.querySelectorAll("button")].find(item => item.textContent === text); expect(found, text).toBeDefined(); return found!; };
const rows = (name: "presets" | "prices") => [...section(name).querySelectorAll<HTMLButtonElement>("[data-settings-list-row]")];
function fill(field: HTMLInputElement, value: string) {
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const draft = () => JSON.parse(document.querySelector("textarea")!.value);
const sent = (request: ReturnType<typeof stub>) => JSON.parse(String(request.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body)).value;
const withoutPriceFields = () => {
  const { price_version: _version, rate_compatible_price_versions: _compatible, ...price_snapshot } = document_.price_snapshot;
  return { ...document_, price_snapshot };
};

afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; clearKeptDraft(); });

it("프리셋 하나의 이름표만 칸에서 고쳐 저장하면 다른 칸과 키 순서는 그대로다", async () => {
  const request = stub();
  await mount(request);
  fill(input(section("presets"), "label"), "Preset Z");
  await click(button(t("jobs.common.save")));
  const expected = withoutPriceFields();
  expected.presets = [{ ...document_.presets[0]!, label: "Preset Z" }, document_.presets[1]!];
  expect(JSON.stringify(sent(request))).toBe(JSON.stringify(expected));
});

it("단가 칸 하나를 비우고 저장하면 그 rate가 null로 나간다", async () => {
  const request = stub();
  await mount(request);
  fill(input(section("prices"), "rateCacheRead"), "");
  await click(button(t("jobs.common.save")));
  expect(sent(request).models[0].rates).toEqual({ ...document_.models[0]!.rates, cache_read: null });
});

it("칸에 맞는 값 오류는 그 칸과 목록 행에 보이고 맞는 칸이 없는 것은 위 목록에 남는다", async () => {
  await mount(stub([
    { path: ["presets", "1", "label"], message: "label required" },
    { path: ["price_snapshot", "sources", "a"], message: "bad source" },
  ]));
  fill(input(section("presets"), "label"), "Preset Z");
  await click(button(t("jobs.common.save")));
  const label = input(section("presets"), "label");
  expect(label.value).toBe("Preset B");
  expect(label.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(label.getAttribute("aria-describedby")!)?.textContent).toBe("label required");
  expect(rows("presets")[1]!.textContent).toContain(t("admin.modelCatalog.rowError"));
  expect(rows("presets")[0]!.textContent).not.toContain(t("admin.modelCatalog.rowError"));
  expect(Array.from(document.querySelectorAll('[role="alert"] li'), item => item.textContent)).toEqual(["price_snapshot.sources.a: bad source"]);
});

it("프리셋 추가는 초안 끝에 행을 더하고 새 행의 id만 입력된다", async () => {
  await mount(stub());
  expect(input(section("presets"), "id").readOnly).toBe(true);
  await click(button(t("admin.modelCatalog.addPreset")));
  expect(draft().presets).toHaveLength(3);
  expect(draft().presets.slice(0, 2)).toEqual(document_.presets);
  const id = input(section("presets"), "id");
  expect(id.readOnly).toBe(false);
  fill(id, "preset-c");
  expect(draft().presets[2].id).toBe("preset-c");
  expect(input(section("presets"), "id").readOnly).toBe(false);
  await click(rows("presets")[0]!);
  expect(input(section("presets"), "id").readOnly).toBe(true);
});
