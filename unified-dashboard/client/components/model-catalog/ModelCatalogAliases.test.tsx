/** @vitest-environment happy-dom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../CatalogSelectionField", async () => {
  const React = await import("react");
  return {
    CatalogSelectionField: ({ ariaLabel, value, options, disabled, invalid, description, onValueChange }: any) => React.createElement("div", null,
      React.createElement("select", {
        "aria-label": ariaLabel, value, disabled, "aria-invalid": invalid || undefined, onChange: (event: any) => onValueChange(event.target.value),
      }, options.map((option: any) => React.createElement("option", { key: option.value, value: option.value }, option.label))),
      description),
  };
});

import { ModelCatalogSettingsTab } from "./ModelCatalogSettingsTab";
import { clearKeptDraft } from "./model-catalog-draft";
import { selectOptionSync, typeIntoSync } from "../../tests/dom_test_helpers";

const document_ = {
  schema_version: 1,
  groups: [],
  presets: [
    { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", model: "model-q1" },
    { id: "codex-6.0-quebec", label: "Quebec 6.0", backend: "codex", model: "model-q0" },
  ],
  models: [],
  price_snapshot: {
    price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01",
    currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [],
  },
  persistent_defaults: { fallback_models: [] },
  task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
  provider_model_prefixes: [],
};
const t = createI18n("ko").t;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stub(issues?: unknown[]) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method !== "PUT") return response({ value: document_, version: 3 });
    if (issues) return response({ detail: { error: { code: "MODEL_CATALOG_INVALID", message: "server message", issues } } }, 422);
    return response({ value: JSON.parse(String(init.body)).value, version: 4 });
  });
}

let root: Root;
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function mount(request: ReturnType<typeof stub>) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  flushSync(() => root.render(createElement(I18nextProvider, { i18n: createI18n("ko") }, createElement(ModelCatalogSettingsTab, { request: request as typeof fetch }))));
  await settle();
}
const aliases = () => {
  const found = document.querySelector<HTMLElement>('[data-catalog-section="aliases"]');
  expect(found).toBeTruthy();
  return found!;
};
const button = (text: string) => { const found = [...document.querySelectorAll("button")].find(item => item.textContent === text); expect(found, text).toBeDefined(); return found!; };
const click = async (element: HTMLElement) => { flushSync(() => element.click()); await settle(); };
const input = (key: string) => aliases().querySelector<HTMLInputElement>(`input[aria-label="${t(`admin.modelCatalog.${key}`)}"]`)!;
const target = () => aliases().querySelector<HTMLSelectElement>(`select[aria-label="${t("admin.modelCatalog.aliasTarget")}"]`)!;
const sent = (request: ReturnType<typeof stub>) => JSON.parse(String(request.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body)).value;

afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; clearKeptDraft(); });

it("패밀리 이름 행을 더해 저장하면 PUT 본문 preset_aliases에 그 행이 실린다", async () => {
  const request = stub();
  await mount(request);
  await click(button(t("admin.modelCatalog.addAlias")));
  typeIntoSync(input("id"), "codex-quebec");
  selectOptionSync(target(), "codex-6.1-quebec");
  typeIntoSync(input("label"), "Quebec");
  await click(button(t("jobs.common.save")));
  expect(sent(request).preset_aliases).toEqual([{ id: "codex-quebec", target: "codex-6.1-quebec", label: "Quebec" }]);
});

it("422 응답의 preset_aliases.<번호>.target 오류가 그 행 칸에 보인다", async () => {
  await mount(stub([{ path: ["preset_aliases", "0", "target"], message: "target is not a model preset id" }]));
  await click(button(t("admin.modelCatalog.addAlias")));
  typeIntoSync(input("id"), "codex-quebec");
  typeIntoSync(input("label"), "Quebec");
  await click(button(t("jobs.common.save")));
  expect(target().getAttribute("aria-invalid")).toBe("true");
  expect(aliases().textContent).toContain("target is not a model preset id");
});

it("저장 전에 더한 패밀리 이름을 기본값 영구 세션 칸에서 골라 저장하면 PUT 본문 model_preset이 그 이름이다", async () => {
  const request = stub();
  await mount(request);
  await click(button(t("admin.modelCatalog.addAlias")));
  typeIntoSync(input("id"), "codex-quebec");
  selectOptionSync(target(), "codex-6.1-quebec");
  typeIntoSync(input("label"), "Quebec");
  const persistent = document.querySelector<HTMLSelectElement>(`[data-catalog-section="defaults"] select[aria-label="${t("admin.modelCatalog.persistentPreset")}"]`)!;
  expect([...persistent.options].map(option => option.value)).toContain("codex-quebec");
  selectOptionSync(persistent, "codex-quebec");
  await click(button(t("jobs.common.save")));
  expect(sent(request).persistent_defaults.model_preset).toBe("codex-quebec");
});
