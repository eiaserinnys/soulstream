/** @vitest-environment jsdom */

import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { CodingAgentsTab } from "./CodingAgentsTab";
import { useOrchestratorStore } from "../store/orchestrator-store";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { UsageStreamFixture } from "../tests/usage-stream-fixture";

vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: { email: "admin@example.test", isAdmin: true } }),
}));

it("keeps the active Codex login open through a usage stream drop", async () => {
  enableReactAct();
  UsageStreamFixture.connections = [];
  vi.stubGlobal("EventSource", UsageStreamFixture);
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/agent-logins/codex") && init?.method === "POST") {
      return Response.json({
        login_id: "codex-login", provider: "codex", state: "url_ready",
        auth_url: "https://example.test/device", user_code: "TEST-CODE", expects_code: false,
        expires_at: null, error: null,
      });
    }
    if (String(input).endsWith("/antigravity-backend")) return Response.json({ value: { enabled: false }, version: 0 });
    return Response.json({ accounts: [], roles: [] });
  });
  vi.stubGlobal("fetch", request);
  const node = {
    nodeId: "local", host: "example.test", port: 0, status: "connected" as const,
    capabilities: {}, connectedAt: 0, sessionCount: 0,
  };
  const view = createDomView();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await view.render(<QueryClientProvider client={client}><CodingAgentsTab sampleNodes={new Map([[node.nodeId, node]])} /></QueryClientProvider>);
    const [stream] = UsageStreamFixture.connections;
    await act(async () => stream.snapshot({
      generatedAt: "now", collectedAt: null,
      nodes: [{
        nodeId: node.nodeId, fetchedAt: null, stale: false, staleSince: null,
        providers: {
          claude: null, antigravity: null, opencode_go: null,
          codex: {
            status: "not_configured", login_supported: true, quotas: [],
            weeklyRemainingPercent: null, weeklyResetAt: null, shortRemainingPercent: null, shortResetAt: null,
          },
        },
      }],
    }));
    const row = view.container.querySelector('[data-provider-id="codex"]')!;
    await act(async () => row.querySelector<HTMLButtonElement>("button")!.click());
    expect(view.container.querySelector('[data-testid="agent-login-user-code"]')?.textContent).toBe("TEST-CODE");
    await act(async () => stream.onerror?.());
    expect(view.container.querySelector('[data-testid="agent-login-user-code"]')?.textContent).toBe("TEST-CODE");
    expect(request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  } finally {
    await view.dispose();
    client.clear();
    vi.unstubAllGlobals();
    useOrchestratorStore.setState({ nodes: new Map(), connectionStatus: "connecting" });
  }
});
