/** @vitest-environment jsdom */

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, findButton, jsonResponse, selectOptionSync, settle, typeInto, waitFor, type DomView } from "../tests/dom_test_helpers";
import { CONFIG_TABS, visibleConfigTabs } from "../components/config/configTabs";
import { RuntimeConfigSettingsTab } from "../components/runtime-config/RuntimeConfigSettingsTab";

const views: DomView[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.dispose();
  vi.restoreAllMocks();
});
function centralConfig() {
  return {
    atom: { enabled: true, serverUrl: "https://atom.example.test", publicUrl: "https://public.example.test", rootNodeId: "root-node", ruleRootIds: ["rule-root"] },
    authBoundary: {
      allowedEmail: "admin@example.test",
      corsAllowedOrigins: ["https://cors.example.test"],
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
      path: "/ingress",
      source: "slack",
      displayName: "Ingress",
      bearerTokenConfigured: false,
      nodeName: null,
      mcpAllowedHosts: ["localhost", "127.0.0.1"],
      eventsStateFile: null,
    },
    claudeOauth: { clientId: "claude-client", callbackUrl: "https://soulstream.example.test/oauth" },
    integrations: {
      typesafeApiKeyConfigured: false,
      turnSummaryOpenaiKeyConfigured: false,
      llmOpenaiApiKeyConfigured: true,
      llmAnthropicApiKeyConfigured: false,
      codexApiKeyConfigured: false,
      hanielOrchUrl: null,
      hanielOrchTokenConfigured: false,
    },
    usageSummary: {
      pollIntervalSeconds: 300,
      sharedAccounts: [["claude", "sample-node", "sample-usage-node"]],
    },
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
      dashUserName: "dash",
      mcpEnabled: false,
      mcpPath: "/mcp",
      mcpRequireAuth: false,
      mcpAllowedHosts: ["localhost"],
      claudeAccountPoolEnabled: true,
      claudeSessionRuntimeV2Enabled: true,
      claudeSessionRuntimeIdleTtlMs: 300_000,
      claudeSessionRuntimeMaxEntries: 16,
      claudeSessionRuntimeTurnTimeoutMs: 1_200_000,
      claudeBackgroundFollowupDeadlineMs: 120_000,
      claudeBackgroundRetentionCapMs: 3_600_000,
      codexAppServerRequestTimeoutMs: null,
      codexAppServerStartupTimeoutMs: null,
      codexDetachedResultRetentionMs: 1_800_000,
      soulRunnerLeaseTimeoutMs: 1_800_000,
      soulRunnerReaperIntervalMs: 15_000,
      soulRunnerTerminalRetentionMs: 86_400_000,
      sessionIsolationLocalMcp: null,
      sessionIsolationTestDatabaseUrlConfigured: false,
    },
  };
}

function nodeConfig() {
  return {
    soulstreamBackends: ["claude"],
    modelCatalogGroups: ["default"],
    worktreeMcpEnabled: true,
    worktreeCreateTimeoutMs: 120_000,
    soulRunnerProcessEnabled: false,
    sessionIsolationMode: "enforce",
    agentsConfigPath: "/srv/agents",
    agentCommonFilesDir: null,
    agyCliPath: null,
    codexCliPath: null,
    claudeAccountsDir: null,
    claudeAuthTokenPath: null,
    claudeSharedHomeDir: null,
    dashUserPortrait: "portrait",
    incomingFileDir: "/srv/incoming",
    soulRunnerStateDir: null,
    soulRunnerArtifactDir: null,
    soulRunnerReleasesDir: null,
    worktreeProjectsRoot: "/srv/projects",
    sessionIsolationPastaPath: null,
    sessionIsolationTestDatabase: null,
    hanielDashboardUrl: "https://haniel.example.test",
    hanielDashboardTokenConfigured: true,
    overrides: {
      atomEnabled: false,
      atomServerUrl: "https://override-atom.example.test",
      atomRuleRootIds: ["override-rule"],
      hanielOrchUrl: "https://orch.example.test",
      hanielOrchTokenConfigured: true,
      workerDefaults: {
        logLevel: "debug",
        mcpEnabled: true,
        codexAppServerRequestTimeoutMs: 5000,
        sessionIsolationTestDatabaseUrlConfigured: true,
      },
    },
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

function secretRow(input: HTMLElement): HTMLElement {
  const row = input.closest<HTMLElement>('[data-testid="config-field-row"]');
  if (!row) throw new Error("Missing field row");
  return row;
}

function enableReactAct() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}

async function renderTab(request: typeof fetch) {
  enableReactAct();
  const view = createDomView();
  views.push(view);
  await view.render(<RuntimeConfigSettingsTab request={request} />);
  return view;
}

describe("runtime config settings tab", () => {
  it("노드 묶음 설치 환경 다음에 관리자 전용 런타임 설정 탭을 둔다", () => {
    const ids = CONFIG_TABS.map(tab => tab.id);
    expect(ids.indexOf("runtime_config")).toBe(ids.indexOf("installation") + 1);
    expect(CONFIG_TABS.find(tab => tab.id === "runtime_config")).toMatchObject({ group: "nodes", adminOnly: true });
    expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "runtime_config")).toBe(false);
  });

  it("처음에 두 GET을 병렬로 보내고 영역과 노드를 바꿀 때 다시 요청하지 않는다", async () => {
    let resolveCentral!: (response: Response) => void;
    let resolveNodes!: (response: Response) => void;
    const { request, calls } = fakeRequest((path, method) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") return new Promise<Response>(resolve => { resolveCentral = resolve; });
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") return new Promise<Response>(resolve => { resolveNodes = resolve; });
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    expect(calls).toHaveLength(2);
    expect(calls.map(call => call.path).sort()).toEqual(["/api/admin/settings/node-runtime-configs", "/api/admin/settings/runtime-config"]);

    await act(async () => {
      resolveNodes(jsonResponse({ version: 5, nodes: { "sample-node": nodeConfig() } }));
    });
    await settle();
    expect(view.container.querySelector('[data-testid="runtime-config-tab"]')).not.toBeNull();
    expect(view.container.textContent).toContain("불러오는 중");

    await act(async () => {
      resolveCentral(jsonResponse({ version: 3, exists: true, config: centralConfig() }));
    });
    await settle();
    expect((fieldInput(view.container, "서버 URL") as HTMLInputElement).value).toBe("https://atom.example.test");

    await click(rowButton("인증 경계", view.container));
    await settle();
    expect((fieldInput(view.container, "허용 이메일") as HTMLInputElement).value).toBe("admin@example.test");

    await click(rowButton("sample-node", view.container));
    await settle();
    expect((fieldInput(view.container, "에이전트 설정 경로") as HTMLInputElement).value).toBe("/srv/agents");
    expect(calls).toHaveLength(2);
  });

  it("시크릿은 비워 두면 키를 생략하고 새 값은 갱신하며 삭제는 빈 문자열을 보낸다", async () => {
    let version = 3;
    let config = centralConfig();
    const { request, calls } = fakeRequest((path, method, rawBody) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") return jsonResponse({ version, exists: true, config });
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") return jsonResponse({ version: 5, nodes: {} });
      if (method === "PUT" && path === "/api/admin/settings/runtime-config") {
        const body = rawBody as { expectedVersion: number; config: { authBoundary: Record<string, unknown> } };
        const patch = body.config.authBoundary;
        config = merge(config, { authBoundary: { ...patch, ...("jwtSecret" in patch ? { jwtSecretConfigured: String(patch.jwtSecret).length > 0 } : {}) } }) as typeof config;
        version += 1;
        return jsonResponse({ version, exists: true, config });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    await settle();
    await click(rowButton("인증 경계", view.container));
    await settle();

    const allowedEmail = fieldInput(view.container, "허용 이메일") as HTMLInputElement;
    const jwtSecret = fieldInput(view.container, "JWT 시크릿") as HTMLInputElement;
    const bearerToken = fieldInput(view.container, "시스템 베어러 토큰") as HTMLInputElement;
    expect(secretRow(jwtSecret).textContent).toContain("저장됨");
    expect(secretRow(bearerToken).textContent).toContain("미설정");
    expect(secretRow(bearerToken).querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);

    const save = buttonByText("저장", view.container);
    expect(save.disabled).toBe(true);
    await typeInto(allowedEmail, "new-admin@example.test");
    await act(async () => allowedEmail.focus());
    expect(save.disabled).toBe(false);
    await act(async () => save.focus());
    await click(save);
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(1));
    await settle();
    expect(calls[2]?.body).toEqual({ expectedVersion: 3, config: { authBoundary: { allowedEmail: "new-admin@example.test" } } });
    expect(document.activeElement).toBe(allowedEmail);
    expect(view.container.textContent).toContain("저장했습니다.");
    expect(calls).toHaveLength(3);

    await typeInto(jwtSecret, "new-secret");
    await act(async () => jwtSecret.focus());
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(2));
    await settle();
    expect(calls[3]?.body).toEqual({ expectedVersion: 4, config: { authBoundary: { jwtSecret: "new-secret" } } });

    const deleteCheckbox = secretRow(jwtSecret).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(deleteCheckbox);
    await settle();
    expect(jwtSecret.disabled).toBe(true);
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(3));
    await settle();
    expect(calls[4]?.body).toEqual({ expectedVersion: 5, config: { authBoundary: { jwtSecret: "" } } });
    expect(secretRow(fieldInput(view.container, "JWT 시크릿")).textContent).toContain("미설정");
    expect(calls.filter(call => call.method === "GET")).toHaveLength(2);
  });

  it("배열, nullable 값, 불리언과 열거형을 계약대로 보낸다", async () => {
    let version = 3;
    let config = centralConfig();
    const { request, calls } = fakeRequest((path, method, rawBody) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") return jsonResponse({ version, exists: true, config });
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") return jsonResponse({ version: 5, nodes: { "sample-node": nodeConfig() } });
      if (method === "PUT" && path === "/api/admin/settings/runtime-config") {
        const body = rawBody as { expectedVersion: number; config: Record<string, unknown> };
        config = merge(config, body.config) as typeof config;
        version += 1;
        return jsonResponse({ version, exists: true, config });
      }
      if (method === "PUT" && path === "/api/admin/settings/node-runtime-configs/sample-node") {
        const body = rawBody as { expectedVersion: number; config: Record<string, unknown> };
        const nodesConfig = merge(nodeConfig(), body.config);
        version += 0;
        return jsonResponse({ version: 6, nodeId: "sample-node", config: nodesConfig });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    await settle();

    await click(view.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="활성화"]')!);
    await typeInto(fieldInput(view.container, "규칙 루트 ID") as HTMLTextAreaElement, " root-a \n\nroot-b\n");
    await typeInto(fieldInput(view.container, "공개 URL") as HTMLInputElement, "");
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(1));
    await settle();
    expect(calls[2]?.body).toEqual({ expectedVersion: 3, config: { atom: { enabled: false, publicUrl: null, ruleRootIds: ["root-a", "root-b"] } } });

    await click(rowButton("사용량 요약", view.container));
    await settle();
    await typeInto(fieldInput(view.container, "공유 계정") as HTMLTextAreaElement, "codex, node-c, node-d\n\nclaude, node-a, node-b");
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(2));
    await settle();
    expect(calls[3]?.body).toEqual({ expectedVersion: 4, config: { usageSummary: { sharedAccounts: [["codex", "node-c", "node-d"], ["claude", "node-a", "node-b"]] } } });

    await click(rowButton("인증 경계", view.container));
    await settle();
    const select = view.container.querySelector<HTMLSelectElement>("select")!;
    selectOptionSync(select, "on");
    await settle();
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(3));
    await settle();
    expect(calls[4]?.body).toEqual({ expectedVersion: 5, config: { authBoundary: { legacyServiceAccess: "on" } } });

    await click(rowButton("sample-node", view.container));
    await settle();
    await typeInto(fieldInput(view.container, "Haniel 대시보드 URL") as HTMLInputElement, "");
    await typeInto(fieldInput(view.container, "Codex 앱 서버 요청 제한 시간(ms)") as HTMLInputElement, "");
    const overrideSwitch = view.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Atom 사용"]')!;
    await click(overrideSwitch);
    await click(buttonByText("저장", view.container));
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(4));
    await settle();
    expect(calls[5]?.body).toEqual({
      expectedVersion: 5,
      config: { hanielDashboardUrl: null, overrides: { atomEnabled: true, workerDefaults: { codexAppServerRequestTimeoutMs: null } } },
    });
  });

  it("409 충돌이면 알리고 저장을 막으며 다시 불러오기로 초점을 옮기고, 422와 503도 알린다", async () => {
    let mode: "conflict" | "invalid" | "badrequest" | "unavailable" = "conflict";
    let version = 3;
    const { request, calls } = fakeRequest((path, method) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") return jsonResponse({ version, exists: true, config: centralConfig() });
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") return jsonResponse({ version: 5, nodes: {} });
      if (method === "PUT" && mode === "conflict") return jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_CONFLICT", message: "conflict" } } }, 409);
      if (method === "PUT" && mode === "invalid") return jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_INVALID", message: "invalid" } } }, 422);
      if (method === "PUT" && mode === "badrequest") return jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_INVALID", message: "bad value" } } }, 400);
      if (method === "PUT") return jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_UNAVAILABLE", message: "unavailable" } } }, 503);
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    await settle();
    await typeInto(fieldInput(view.container, "서버 URL") as HTMLInputElement, "https://changed.example.test");
    const save = buttonByText("저장", view.container);
    await click(save);
    await settle();
    const alert = view.container.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain("다른 곳에서 먼저 바뀌었습니다");
    expect(alert.dataset.v3SelectableContent).toBe("true");
    expect(buttonByText("저장", view.container).disabled).toBe(true);
    const reload = buttonByText("다시 불러오기", view.container);
    expect(document.activeElement).toBe(reload);
    expect(calls.filter(call => call.method === "GET")).toHaveLength(2);

    await click(reload);
    await settle();
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(calls.filter(call => call.method === "GET")).toHaveLength(4);

    await typeInto(fieldInput(view.container, "서버 URL") as HTMLInputElement, "https://changed-again.example.test");
    mode = "invalid";
    await click(buttonByText("저장", view.container));
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("입력한 런타임 설정 값이 올바르지 않습니다");

    mode = "badrequest";
    await click(buttonByText("저장", view.container));
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("입력한 런타임 설정 값이 올바르지 않습니다");

    mode = "unavailable";
    await click(buttonByText("저장", view.container));
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("런타임 설정 서비스를 사용할 수 없습니다");
  });

  it("처음 불러오기에 실패하면 같은 틀 안에서 다시 불러오기를 보여 준다", async () => {
    let fail = true;
    const { request, calls } = fakeRequest((path, method) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") {
        return fail ? jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_UNAVAILABLE", message: "down" } } }, 503) : jsonResponse({ version: 3, exists: true, config: centralConfig() });
      }
      return jsonResponse({ version: 5, nodes: {} });
    });
    const view = await renderTab(request);
    await settle();
    expect(view.container.querySelector('[data-testid="runtime-config-tab"]')).not.toBeNull();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("런타임 설정 서비스를 사용할 수 없습니다");
    expect(buttonByText("다시 불러오기", view.container)).toBeDefined();
    expect(calls).toHaveLength(2);

    fail = false;
    await click(buttonByText("다시 불러오기", view.container));
    await settle();
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect((fieldInput(view.container, "서버 URL") as HTMLInputElement).value).toBe("https://atom.example.test");
    expect(calls).toHaveLength(4);
  });

  it("노드를 추가·저장·삭제하며 응답을 바로 반영하고 저장 중 중복 클릭을 막는다", async () => {
    let nodesVersion = 5;
    let nodes: Record<string, ReturnType<typeof nodeConfig>> = { "sample-node": nodeConfig() };
    let releaseSave: (() => void) | undefined;
    const { request, calls } = fakeRequest(async (path, method, rawBody) => {
      if (method === "GET" && path === "/api/admin/settings/runtime-config") return jsonResponse({ version: 3, exists: true, config: centralConfig() });
      if (method === "GET" && path === "/api/admin/settings/node-runtime-configs") return jsonResponse({ version: nodesVersion, nodes });
      if (method === "PUT" && path.startsWith("/api/admin/settings/node-runtime-configs/")) {
        await new Promise<void>(resolve => { releaseSave = resolve; });
        const nodeId = path.split("/").at(-1)!;
        const body = rawBody as { expectedVersion: number; config: Record<string, unknown> };
        nodesVersion = body.expectedVersion + 1;
        const next = merge(nodes[nodeId] ?? nodeConfig(), body.config) as ReturnType<typeof nodeConfig>;
        nodes = { ...nodes, [nodeId]: next };
        return jsonResponse({ version: nodesVersion, nodeId, config: next });
      }
      if (method === "DELETE" && path.startsWith("/api/admin/settings/node-runtime-configs/")) {
        const nodeId = path.split("/").at(-1)!;
        const body = rawBody as { expectedVersion: number };
        nodesVersion = body.expectedVersion + 1;
        const { [nodeId]: _removed, ...rest } = nodes;
        nodes = rest;
        return jsonResponse({ version: nodesVersion });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const view = await renderTab(request);
    await settle();

    await click(rowButton("새 노드 추가", view.container));
    await settle();
    expect(document.activeElement).toBeDefined();
    expect((fieldInput(view.container, "노드 ID") as HTMLInputElement).value).toBe("");
    expect(buttonByText("저장", view.container).disabled).toBe(true);

    await typeInto(fieldInput(view.container, "노드 ID") as HTMLInputElement, "sample-node");
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("이미 등록된 노드 ID");
    expect(buttonByText("저장", view.container).disabled).toBe(true);

    await typeInto(fieldInput(view.container, "노드 ID") as HTMLInputElement, "sample-new");
    await settle();
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(buttonByText("저장", view.container).disabled).toBe(false);
    expect((fieldInput(view.container, "워크트리 생성 제한 시간(ms)") as HTMLInputElement).value).toBe("120000");
    await click(view.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="끝난 카드 폴더 자동 정리"]')!);
    await click(view.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="워크트리 MCP 사용"]')!);
    const save = buttonByText("저장", view.container);
    await click(save);
    await click(save);
    await settle();
    expect(calls.filter(call => call.method === "PUT")).toHaveLength(1);
    expect(view.container.querySelector('[data-testid="runtime-config-tab"]')?.getAttribute("aria-busy")).toBe("true");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await act(async () => { releaseSave?.(); });
    await waitFor(() => expect(calls.filter(call => call.method === "PUT")).toHaveLength(1));
    await settle();
    expect(calls.filter(call => call.method === "PUT")).toHaveLength(1);
    const put = calls.find(call => call.method === "PUT")!;
    expect(put.path).toBe("/api/admin/settings/node-runtime-configs/sample-new");
    expect(put.body).toEqual({ expectedVersion: 5, config: { worktreeMcpEnabled: true, unitFolderSweepEnabled: false } });
    expect(rowButton("sample-new", view.container)).toBeDefined();
    expect(calls.filter(call => call.method === "GET")).toHaveLength(2);

    await click(buttonByText("노드 설정 삭제", view.container));
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("삭제할까요");
    await click(buttonByText("삭제", view.container));
    await settle();
    const del = calls.find(call => call.method === "DELETE")!;
    expect(del.path).toBe("/api/admin/settings/node-runtime-configs/sample-new");
    expect(del.body).toEqual({ expectedVersion: 6 });
    expect(findButton("sample-new", view.container)).toBeUndefined();
    expect(calls.filter(call => call.method === "GET")).toHaveLength(2);
  });
});
