/** @vitest-environment jsdom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import { ModelCatalogSettingsTab } from "./ModelCatalogSettingsTab";
import { clearKeptDraft } from "./model-catalog-draft";

const document_ = { schema_version: 1, groups: [], presets: [{ id: "preset-a", label: "Preset A", backend: "codex", model: "model-a" }], models: [], persistent_defaults: { model_preset: "preset-a", fallback_models: [] } };
const model = { id: "auto-b", label: "Auto B", backend: "codex", model: "model-b", supported_efforts: ["low", "high"], default_effort: "high", nodes: ["node-a"] };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function stub(fail = false) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/discovered")) return response(fail ? {} : { models: [model, { ...model, id: "auto-a", label: "Auto A", model: "model-a" }] }, fail ? 503 : 200);
    if (init?.method === "PUT") return response({ value: JSON.parse(String(init.body)).value, version: 2, source: "settings" });
    return response({ value: document_, version: 1, source: "settings" });
  });
}
let root: Root;
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function mount(request: ReturnType<typeof stub>) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  flushSync(() => root.render(createElement(I18nextProvider, { i18n: createI18n("ko") }, createElement(ModelCatalogSettingsTab, { request: request as typeof fetch }))));
  await settle();
}
const button = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent === label)!;
afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; clearKeptDraft(); });

it("adds a discovered model, selects it, hides it and saves the preset", async () => {
  const request = stub();
  await mount(request);
  expect(document.querySelector('[data-catalog-section="discovered"]')?.textContent).toContain("Auto B");
  expect(document.querySelector('[data-catalog-section="discovered"]')?.textContent).not.toContain("Auto A");
  flushSync(() => button("프리셋으로 추가").click()); await settle();
  const id = document.querySelector<HTMLInputElement>('[id="model-catalog-presets.1.id"]')!;
  expect(id.value).toBe("auto-b"); expect(id.readOnly).toBe(false); expect(document.activeElement).toBe(id);
  expect(document.querySelector('[data-catalog-section="discovered"]')?.textContent).not.toContain("Auto B");
  flushSync(() => button("저장").click()); await settle();
  const put = request.mock.calls.find(([, init]) => init?.method === "PUT")!;
  const { nodes: _nodes, ...preset } = model;
  expect(JSON.parse(String(put[1]!.body)).value.presets).toEqual([...document_.presets, preset]);
});

it("keeps preset editing and saving available when discovery fails", async () => {
  const request = stub(true);
  await mount(request);
  expect(document.querySelector('[data-catalog-section="discovered"]')?.textContent).toContain("모델을 불러오지 못했습니다");
  const label = document.querySelector<HTMLInputElement>('[id="model-catalog-presets.0.label"]')!;
  flushSync(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(label, "Preset Z"); label.dispatchEvent(new Event("input", { bubbles: true })); });
  flushSync(() => button("저장").click()); await settle();
  const put = request.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body)).value.presets[0].label).toBe("Preset Z");
});
