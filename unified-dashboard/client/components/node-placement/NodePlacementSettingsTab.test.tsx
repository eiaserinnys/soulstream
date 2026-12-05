/** @vitest-environment jsdom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import { useOrchestratorStore } from "../../store/orchestrator-store";
import { NodePlacementSettingsTab } from "./NodePlacementSettingsTab";
import { clearKeptIsolationDraft } from "./session-isolation-draft";

vi.mock("../CatalogSelectionField", async () => {
  const React = await import("react");
  return { CatalogSelectionField: ({ ariaLabel, value, options, disabled, onValueChange }: any) =>
    React.createElement("select", { "aria-label": ariaLabel, value, disabled, onChange: (event: any) => onValueChange(event.target.value) },
      React.createElement("option", { value: "" }, ""),
      ...options.map((option: any) => React.createElement("option", { key: option.value, value: option.value }, option.label))) };
});

const t = createI18n("ko").t;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const isolationDocument = {
  additionalSensitiveRoots: ["/tmp/sample-secret"], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
  nodes: {}, localMcp: [], excludedMcpServerNames: [],
};
const nodeEndpoint = "/api/admin/settings/default-execution-node";
const isolationEndpoint = "/api/admin/settings/session-isolation";

function stub(options: { nodeId?: string | null; isolation?: unknown; isolationPut?: () => Response } = {}) {
  const nodeId = options.nodeId === undefined ? "node-a" : options.nodeId;
  const isolation = options.isolation === undefined ? isolationDocument : options.isolation;
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const node = String(url) === nodeEndpoint;
    if (init?.method === "PUT") {
      if (!node && options.isolationPut) return options.isolationPut();
      return response({ value: JSON.parse(String(init.body)).value, version: 9, source: "settings" });
    }
    if (node) return response(nodeId === null ? { value: null, version: 0, source: "default" } : { value: { nodeId }, version: 4, source: "settings" });
    return response(isolation === null ? { value: null, version: 0, source: "default" } : { value: isolation, version: 2, source: "settings" });
  });
}

let root: Root;
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
async function mount(request: ReturnType<typeof stub>, connected: string[] = ["node-a", "node-b"]) {
  useOrchestratorStore.getState().setNodes(connected.map(nodeId => ({
    nodeId, host: "host", port: 1, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 0,
  })));
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  flushSync(() => root.render(createElement(I18nextProvider, { i18n: createI18n("ko") }, createElement(NodePlacementSettingsTab, { request: request as typeof fetch }))));
  await settle();
}
const section = (title: string) => { const found = document.querySelector(`section[aria-label="${title}"]`); expect(found, title).toBeTruthy(); return found!; };
const nodeSection = () => section(t("admin.nodePlacement.defaultNode.title"));
const isolationSection = () => section(t("admin.nodePlacement.isolation.title"));
const button = (scope: Element, text: string) => { const found = [...scope.querySelectorAll("button")].find(item => item.textContent === text); expect(found, text).toBeDefined(); return found!; };
const click = async (scope: Element, text: string) => { flushSync(() => button(scope, text).click()); await settle(); };
const select = () => { const found = nodeSection().querySelector<HTMLSelectElement>(`select[aria-label="${t("admin.nodePlacement.defaultNode.title")}"]`); expect(found).toBeTruthy(); return found!; };
const editor = () => { const found = isolationSection().querySelector("textarea"); expect(found).toBeTruthy(); return found!; };
function type(text: string) {
  const area = editor();
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const putBody = (request: ReturnType<typeof stub>, endpoint: string) => {
  const call = request.mock.calls.find(([url, init]) => String(url) === endpoint && init?.method === "PUT");
  expect(call, endpoint).toBeDefined();
  return JSON.parse(String(call![1]!.body));
};
afterEach(() => {
  if (root) flushSync(() => root.unmount());
  document.body.innerHTML = "";
  clearKeptIsolationDraft();
  useOrchestratorStore.getState().setNodes([]);
});

it("노드를 골라 저장하면 받은 판 번호와 함께 보낸다", async () => {
  const request = stub();
  await mount(request);
  expect(select().value).toBe("node-a");
  expect(button(nodeSection(), t("jobs.common.save")).disabled).toBe(true);
  flushSync(() => { select().value = "node-b"; select().dispatchEvent(new Event("change", { bubbles: true })); });
  await click(nodeSection(), t("jobs.common.save"));
  expect(putBody(request, nodeEndpoint)).toEqual({ value: { nodeId: "node-b" }, expectedVersion: 4 });
  expect(button(nodeSection(), t("jobs.common.save")).disabled).toBe(true);
});

it("저장된 노드가 연결 목록에 없어도 선택 칸에 보인다", async () => {
  await mount(stub({ nodeId: "node-away" }));
  expect(select().value).toBe("node-away");
  expect(select().selectedOptions[0]!.textContent).toBe(`node-away ${t("admin.nodePlacement.defaultNode.disconnectedMark")}`);
});

it("격리 문서가 없으면 새 문서를 만들어 판 번호 0으로 저장한다", async () => {
  const request = stub({ isolation: null });
  await mount(request);
  expect(isolationSection().textContent).toContain(t("admin.nodePlacement.isolation.empty"));
  await click(isolationSection(), t("admin.nodePlacement.isolation.create"));
  await click(isolationSection(), t("jobs.common.save"));
  expect(putBody(request, isolationEndpoint)).toEqual({ expectedVersion: 0, value: {
    additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
    nodes: {}, localMcp: [], excludedMcpServerNames: [],
  } });
});

it("격리 문서가 충돌하면 문구를 보이고 저장을 끈 채 초안을 남긴다", async () => {
  await mount(stub({ isolationPut: () => response({ detail: { error: { code: "SESSION_ISOLATION_CONFLICT", message: "server message", issues: [] } } }, 409) }));
  type(editor().value.replace("sample-secret", "sample-other"));
  const draft = editor().value;
  await click(isolationSection(), t("jobs.common.save"));
  expect(isolationSection().textContent).toContain(t("jobs.common.conflict"));
  expect(button(isolationSection(), t("jobs.common.save")).disabled).toBe(true);
  expect(editor().value).toBe(draft);
});
