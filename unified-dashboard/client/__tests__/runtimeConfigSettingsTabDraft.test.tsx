/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, jsonResponse, selectOptionSync, settle, typeInto, waitFor, type DomView } from "../tests/dom_test_helpers";
import { RuntimeConfigSettingsTab } from "../components/runtime-config/RuntimeConfigSettingsTab";

const views: DomView[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.dispose();
  vi.restoreAllMocks();
});

function centralConfig() {
  return {
    atom: { enabled: true, serverUrl: "https://atom.example.test", publicUrl: null, rootNodeId: null, ruleRootIds: [] },
    authBoundary: {
      allowedEmail: "admin@example.test",
      corsAllowedOrigins: ["https://app.example.test"],
      soulstreamPublicUrl: "https://soulstream.example.test",
      legacyServiceAccess: "off",
      jwtSecretConfigured: true,
      systemBearerTokenConfigured: false,
      dashboardAdminPasswordConfigured: false,
      tailscaleAuthEnabled: false,
      tailscaleAllowedLogin: "",
    },
    externalIngress: {
      enabled: false,
      path: "",
      source: "",
      displayName: "",
      bearerTokenConfigured: false,
      nodeName: null,
      mcpAllowedHosts: ["localhost", "127.0.0.1"],
      eventsStateFile: null,
    },
    claudeOauth: { clientId: "", callbackUrl: "" },
    integrations: {
      typesafeApiKeyConfigured: false,
      turnSummaryOpenaiKeyConfigured: false,
      llmOpenaiApiKeyConfigured: false,
      llmAnthropicApiKeyConfigured: false,
      codexApiKeyConfigured: false,
      hanielOrchUrl: null,
      hanielOrchTokenConfigured: false,
    },
    usageSummary: { pollIntervalSeconds: 300, sharedAccounts: [] },
    orchestrator: {
      dashboardDir: "/srv/dashboard",
      agentCharactersDir: null,
      portableNodeReleasesDir: null,
      agyCliPath: null,
      codexCliPath: null,
      defaultPasAgentId: null,
      persistentSessionBootstrap: false,
      installLanguage: "ko",
      soulRunnerProcessEnabled: false,
      soulRunnerLeaseTimeoutMs: 1_800_000,
    },
    workerDefaults: {
      logLevel: "info",
      mcpPath: "/mcp",
      sessionIsolationTestDatabaseUrlConfigured: false,
    },
  };
}

function nodeConfig() {
  return {
    worktreeCreateTimeoutMs: 120_000,
    sessionIsolationMode: "off",
    dashUserPortrait: "portrait",
    hanielDashboardTokenConfigured: false,
  };
}

type Handler = (path: string, method: string, body: unknown) => Response | Promise<Response>;

function fakeRequest(handler: Handler) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const request = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, body });
    return handler(path, method, body);
  }) as unknown as typeof fetch;
  return { request, calls };
}

function merge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value) && next[key] && typeof next[key] === "object" && !Array.isArray(next[key])) {
      next[key] = merge(next[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      next[key] = structuredClone(value);
    }
  }
  return next;
}

function rowButton(title: string, scope: ParentNode = document.body): HTMLButtonElement {
  const row = [...scope.querySelectorAll<HTMLButtonElement>("[data-settings-list-row]")].find(button => button.textContent?.trim() === title);
  if (!row) throw new Error(`Missing row: ${title}`);
  return row;
}

function fieldInput(container: ParentNode, label: string): HTMLInputElement | HTMLTextAreaElement {
  const element = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input[aria-label="${label}"], textarea[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing input: ${label}`);
  return element;
}

async function renderTab(request: typeof fetch) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const view = createDomView();
  views.push(view);
  await view.render(<RuntimeConfigSettingsTab request={request} />);
  return view;
}

describe("runtime config draft and validation notice", () => {
  it("stores only edited fields so a node save after a global save never sends stale inherited overrides", async () => {
    let centralVersion = 3;
    let central = centralConfig();
    const nodesVersion = 5;
    const nodes = { "sample-node": nodeConfig() };
    const { request, calls } = fakeRequest((path, method, rawBody) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") {
        return jsonResponse({ version: centralVersion, exists: true, config: central });
      }
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") {
        return jsonResponse({ version: nodesVersion, nodes });
      }
      if (method === "PUT" && path === "/api/admin/settings/runtime-config") {
        const body = rawBody as { expectedVersion: number; config: Record<string, unknown> };
        central = merge(central, body.config) as typeof central;
        centralVersion += 1;
        return jsonResponse({ version: centralVersion, exists: true, config: central });
      }
      if (method === "PUT" && path === "/api/admin/settings/node-runtime-configs/sample-node") {
        const body = rawBody as { expectedVersion: number; config: Record<string, unknown> };
        const next = merge(nodes["sample-node"], body.config) as typeof nodes["sample-node"];
        return jsonResponse({ version: nodesVersion + 1, nodeId: "sample-node", config: next });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    await settle();

    await click(rowButton("sample-node", view.container));
    await settle();
    await typeInto(fieldInput(view.container, "대시보드 사용자 초상화") as HTMLInputElement, "portrait-edited");

    await click(rowButton("노드 기본값", view.container));
    await settle();
    const logLevel = view.container.querySelector<HTMLSelectElement>("select")!;
    selectOptionSync(logLevel, "debug");
    await settle();
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(1));
    await settle();

    await click(rowButton("sample-node", view.container));
    await settle();
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(2));
    await settle();
    const nodePut = calls.find(call => call.method === "PUT" && call.path.includes("node-runtime-configs"))!;
    expect(nodePut.body).toEqual({
      expectedVersion: nodesVersion,
      config: { dashUserPortrait: "portrait-edited" },
    });
    expect([...logLevel.options].map(option => option.value)).toEqual(["fatal", "error", "warn", "info", "debug", "trace"]);
  });

  it("422 칸 이름이 soulstreamBackends.0이어도 화면 라벨로 보인다", async () => {
    const serverMessage = "NODE_NAME is required when MCP_EXTERNAL_INGRESS_ENABLED=true";
    const { request } = fakeRequest((path, method) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") {
        return jsonResponse({ version: 3, exists: true, config: centralConfig() });
      }
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") {
        return jsonResponse({ version: 5, nodes: {} });
      }
      if (method === "PUT") {
        return jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_INVALID", message: serverMessage, issues: [{ field: "externalIngress.nodeName", code: "required", relatedField: "externalIngress.enabled" }, { field: "soulstreamBackends.0", code: "format" }] } } }, 422);
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    await settle();
    await typeInto(fieldInput(view.container, "서버 URL") as HTMLInputElement, "https://invalid.example.test");
    await click(buttonByText("저장", view.container));
    await settle();
    const alerts = view.container.querySelectorAll<HTMLElement>('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toContain("입력한 런타임 설정 값이 올바르지 않습니다.");
    expect(alerts[0]!.textContent).not.toContain(serverMessage);
    expect(alerts[0]!.textContent).toContain("노드 이름");
    expect(alerts[0]!.textContent).toContain("외부 MCP 접속");
    expect(alerts[0]!.textContent).toContain("Soulstream 백엔드");
    expect(alerts[0]!.dataset.v3SelectableContent).toBe("true");
  });
});

it("저장 안내가 뜬 뒤 상위가 다시 그려져도 scrollIntoView가 더 불리지 않는다", async () => {
  const { request } = fakeRequest((path, method) => {
    if (method === "PUT") return jsonResponse({ version: 6, nodeId: "sample-node", config: nodeConfig() });
    if (method === "DELETE") return jsonResponse({ version: 7 });
    if (path === "/api/admin/settings/runtime-config") return jsonResponse({ version: 3, exists: true, config: centralConfig() });
    return jsonResponse({ version: 5, nodes: { "sample-node": nodeConfig() } });
  });
  const original = Element.prototype.scrollIntoView;
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const announced = () => scroll.mock.contexts.filter(element => (element as Element).getAttribute("role") === "status").length;
  try {
    const view = await renderTab(request);
    await settle();
    await click(rowButton("sample-node", view.container));
    await settle();
    await click(view.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="워크트리 MCP 사용"]')!);
    await click(buttonByText("저장", view.container));
    await settle();
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe("저장했습니다.");
    expect(announced()).toBe(1);
    scroll.mockClear();
    await view.render(<RuntimeConfigSettingsTab request={request} />);
    expect(scroll).not.toHaveBeenCalled();

    await click(buttonByText("노드 설정 삭제", view.container));
    await settle();
    scroll.mockClear();
    await click(buttonByText("삭제", view.container));
    await settle();
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe("삭제했습니다.");
    expect(announced()).toBe(1);
    scroll.mockClear();
    await view.render(<RuntimeConfigSettingsTab request={request} />);
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

it("only sends resets for explicit overrides", async () => {
  const nodes = { inherited: nodeConfig(), custom: { ...nodeConfig(), overrides: { hanielOrchTokenConfigured: true } } };
  const { request, calls } = fakeRequest((path, method) => jsonResponse(method === "PUT"
    ? { version: 2, nodeId: "custom", config: nodeConfig() }
    : path.endsWith("runtime-config") ? { version: 1, exists: true, config: centralConfig() } : { version: 1, nodes }));
  const { container } = await renderTab(request);
  await settle();
  await click(rowButton("inherited", container));
  expect(container.textContent).toContain("전역 값 사용");
  expect(container.textContent).not.toContain("전역 값으로 되돌리기");
  await click(rowButton("custom", container));
  const reset = [...container.querySelectorAll("label")].find(label => label.textContent?.includes("전역 값으로 되돌리기"))!;
  await click(reset.querySelector("input")!);
  await click(buttonByText("저장", container));
  expect(calls.find(call => call.method === "PUT")?.body).toEqual({ expectedVersion: 1, config: {}, unsetOverrides: ["hanielOrchToken"] });
});
