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
  presets: [{ id: "preset-a", label: "Preset A", backend: "claude", model: "model-a", group: "group-a" }],
  models: [{ provider: "provider-a", model: "model-a", aliases: [], rates: { input: 2, cache_read: null, cache_write_5m: 3, cache_write_1h: 4, output: 5 } }],
  price_snapshot: {
    price_version: "price-a", rate_compatible_price_versions: ["price-older"], as_of: "2025-01-01", checked_at: "2025-01-01",
    currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [],
  },
  persistent_defaults: { model_preset: "preset-a", fallback_models: [] },
  unlisted_block: { keep: true },
};
const t = createI18n("ko").t;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const failure = (status: number, code: string, issues: unknown[] = []) => response({ detail: { error: { code, message: "server message", issues } } }, status);

function stub(options: { value?: unknown; source?: "file" | "settings"; version?: number; put?: () => Response } = {}) {
  const value = options.value === undefined ? document_ : options.value;
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      if (options.put) return options.put();
      return response({ value: JSON.parse(String(init.body)).value, version: (options.version ?? 0) + 1, source: "settings" });
    }
    return response({ value, version: options.version ?? 0, source: options.source ?? "file" });
  });
}

let root: Root;
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function mount(request: ReturnType<typeof stub>) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  flushSync(() => root.render(createElement(I18nextProvider, { i18n: createI18n("ko") }, createElement(ModelCatalogSettingsTab, { request: request as typeof fetch }))));
  await settle();
}
const button = (text: string) => { const found = [...document.querySelectorAll("button")].find(item => item.textContent === text); expect(found, text).toBeDefined(); return found!; };
const click = async (text: string) => { flushSync(() => button(text).click()); await settle(); };
const editor = () => { const found = document.querySelector("textarea"); expect(found).toBeTruthy(); return found!; };
function type(text: string) {
  const area = editor();
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const puts = (request: ReturnType<typeof stub>) => request.mock.calls.filter(([, init]) => init?.method === "PUT");
const putBody = (request: ReturnType<typeof stub>) => JSON.parse(String(puts(request)[0]![1]!.body));
const relabel = () => type(editor().value.replace("Preset A", "Preset B"));
afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; clearKeptDraft(); });

it("파일 원천은 안내와 문서 글을 보이고 중앙 설정 원천은 안내를 두지 않는다", async () => {
  await mount(stub());
  expect(document.body.textContent).toContain(t("admin.modelCatalog.fileSource"));
  expect(JSON.parse(editor().value)).toEqual(document_);
  flushSync(() => root.unmount()); document.body.innerHTML = "";
  await mount(stub({ source: "settings", version: 3 }));
  expect(JSON.parse(editor().value)).toEqual(document_);
  expect(document.body.textContent).not.toContain(t("admin.modelCatalog.fileSource"));
});

it("라벨만 고쳐 저장하면 서버가 정하는 두 칸만 뺀 문서를 받은 판 번호로 보낸다", async () => {
  const request = stub({ source: "settings", version: 3 });
  await mount(request);
  expect(button(t("jobs.common.save")).disabled).toBe(true);
  relabel();
  await click(t("jobs.common.save"));
  const { price_version: _version, rate_compatible_price_versions: _compatible, ...price_snapshot } = document_.price_snapshot;
  const expected = { ...document_, presets: [{ ...document_.presets[0], label: "Preset B" }], price_snapshot };
  expect(putBody(request).expectedVersion).toBe(3);
  expect(JSON.stringify(putBody(request).value)).toBe(JSON.stringify(expected));
});

it("충돌하면 초안을 지킨 채 저장을 끄고 다시 불러오면 풀린다", async () => {
  const request = stub({ source: "settings", version: 2, put: () => failure(409, "MODEL_CATALOG_CONFLICT") });
  await mount(request);
  relabel();
  const draft = editor().value;
  await click(t("jobs.common.save"));
  expect(document.body.textContent).toContain(t("jobs.common.conflict"));
  expect(button(t("jobs.common.save")).disabled).toBe(true);
  expect(editor().value).toBe(draft);
  const reads = () => request.mock.calls.filter(([, init]) => init?.method !== "PUT").length;
  const before = reads();
  await click(t("jobs.common.reload"));
  expect(reads()).toBe(before + 2);
  expect(document.body.textContent).not.toContain(t("jobs.common.conflict"));
  expect(editor().value).toContain("Preset A");
});

it("값 오류는 경로와 문구 목록으로 보이고 초안을 지킨다", async () => {
  const issues = [{ path: ["price_snapshot", "sources", "a"], message: "source required" }, { path: [], message: "Expected an object" }];
  await mount(stub({ put: () => failure(422, "MODEL_CATALOG_INVALID", issues) }));
  relabel();
  const draft = editor().value;
  await click(t("jobs.common.save"));
  expect(Array.from(document.querySelectorAll('[role="alert"] li'), item => item.textContent))
    .toEqual(["price_snapshot.sources.a: source required", "Expected an object"]);
  expect(editor().value).toBe(draft);
});

it("문서가 없으면 새 뼈대를 만들어 판 번호 0으로 저장하고 응답을 반영한다", async () => {
  const saved = { ...document_, presets: [{ ...document_.presets[0], label: "Server Label" }] };
  const request = stub({ value: null, put: () => response({ value: saved, version: 1, source: "settings" }) });
  await mount(request);
  expect(document.body.textContent).toContain(t("admin.modelCatalog.empty"));
  expect(document.querySelector("textarea")).toBeNull();
  await click(t("admin.modelCatalog.create"));
  const skeleton = JSON.parse(editor().value);
  expect(skeleton.schema_version).toBe(1);
  expect(skeleton.presets).toEqual([]);
  expect(skeleton.persistent_defaults.model_preset).toBe("");
  type(JSON.stringify({ ...skeleton, groups: ["group-a"] }, null, 2));
  await click(t("jobs.common.save"));
  expect(putBody(request).expectedVersion).toBe(0);
  expect(putBody(request).value.groups).toEqual(["group-a"]);
  expect(JSON.parse(editor().value)).toEqual(saved);
  expect(document.body.textContent).not.toContain(t("admin.modelCatalog.empty"));
  expect(document.body.textContent).not.toContain(t("admin.modelCatalog.fileSource"));
  expect(button(t("jobs.common.save")).disabled).toBe(true);
});

it("JSON 문법 오류는 요청을 보내지 않고 편집기 아래에 보인다", async () => {
  const request = stub();
  await mount(request);
  type("{ \"schema_version\": ");
  await click(t("jobs.common.save"));
  expect(puts(request)).toHaveLength(0);
  expect(editor().getAttribute("aria-invalid")).toBe("true");
  const error = document.getElementById(editor().getAttribute("aria-describedby")!);
  expect(error?.getAttribute("role")).toBe("alert");
  expect(editor().compareDocumentPosition(error!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

const unmount = () => { flushSync(() => root.unmount()); document.body.innerHTML = ""; };

it("초안을 고친 뒤 탭 본문을 내렸다 다시 올리면 고친 글과 저장 켜짐이 남는다", async () => {
  const request = stub({ source: "settings", version: 3 });
  await mount(request);
  relabel();
  const draft = editor().value;
  unmount();
  await mount(request);
  expect(editor().value).toBe(draft);
  expect(button(t("jobs.common.save")).disabled).toBe(false);
});

it("남은 초안은 다시 불러오기를 누르면 버려지고 저장이 꺼진다", async () => {
  const request = stub({ source: "settings", version: 3 });
  await mount(request);
  const loaded = editor().value;
  relabel();
  unmount();
  await mount(request);
  expect(editor().value).not.toBe(loaded);
  await click(t("jobs.common.reload"));
  expect(editor().value).toBe(loaded);
  expect(button(t("jobs.common.save")).disabled).toBe(true);
  unmount();
  await mount(request);
  expect(editor().value).toBe(loaded);
});
