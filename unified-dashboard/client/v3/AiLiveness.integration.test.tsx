/** @vitest-environment jsdom */

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { UsageSummarySnapshot } from "@seosoyoung/soul-ui";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { UsageStreamFixture } from "../tests/usage-stream-fixture";
import { useOrchestratorStore } from "../store/orchestrator-store";
import { AiLivenessPill } from "./AiLivenessPill";
import { ManagerCockpit } from "./ManagerCockpit";
import { V3GlobalToolbar } from "./V3GlobalToolbar";
import { useAiLiveness } from "./useAiLiveness";

const node = {
  nodeId: "local", host: "private.internal", port: 5200, status: "connected" as const,
  capabilities: {}, connectedAt: 0, sessionCount: 0,
};
const nodes = new Map([[node.nodeId, node]]);
const connectivity = { ready: true, connectedNodeIds: new Set(nodes.keys()) };
const queuedCard = { nodeId: "local", status: "queued", modelPreset: "custom-preset" };

function snapshot(auth_state: "needs_relogin" | "ok"): UsageSummarySnapshot {
  return {
    generatedAt: "2026-12-30T00:00:00Z", collectedAt: null,
    nodes: [{
      nodeId: "local", fetchedAt: null, stale: false, staleSince: null,
      providers: {
        codex: null, antigravity: null, opencode_go: null,
        claude: {
          mode: "pool", status: "auto", can_use: true, quotas: [],
          weeklyRemainingPercent: null, weeklyResetAt: null, shortRemainingPercent: null, shortResetAt: null,
          accounts: [{
            id: "claude-account", source: "central", email: "private@example.org", plan: null,
            enabled: true, priority: null, auth_state, usage: { five_hour: null, seven_day: null },
            observed_at: null, blocked: null, active_sessions: 0,
          }],
        },
      },
    }],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useOrchestratorStore.setState({ nodes: new Map(), connectionStatus: "connecting" });
});

it.each([true, false])("recovers the cockpit and Settings warning together (admin=%s)", async isAdmin => {
  enableReactAct();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("EventSource", UsageStreamFixture);
  const request = vi.fn(async (_input: RequestInfo | URL) => Response.json({ model_presets: [{ id: "custom-preset", backend: "claude" }] }));
  vi.stubGlobal("fetch", request);
  UsageStreamFixture.connections = [];
  useOrchestratorStore.setState({ nodes, connectionStatus: "connected" });
  const view = createDomView();
  const onOpenSettings = vi.fn();
  function Probe() {
    const ai = useAiLiveness("viewer@example.org", isAdmin, [queuedCard]);
    return <>
      <ManagerCockpit cards={[]} folders={[]} nodes={nodes} nodeConnectivity={connectivity}
        onOpenCard={vi.fn()} aiStatus={ai && <AiLivenessPill status={ai} canManage={isAdmin} onOpenSettings={onOpenSettings} />} />
      <V3GlobalToolbar variant="minimal" onOpenConfig={vi.fn()} aiLiveness={ai} />
    </>;
  }
  try {
    await view.render(<Probe />);
    const [stream] = UsageStreamFixture.connections;
    expect(view.container.querySelector(".v3-cockpit-ai-pill")).toBeNull();
    await act(async () => stream.snapshot(snapshot("needs_relogin")));
    const pill = view.container.querySelector<HTMLButtonElement>('button[data-ai-state="not_authenticated"]')!;
    expect(pill.textContent).toContain("1");
    expect(request.mock.calls.filter(([url]) => String(url).endsWith("/model-presets"))).toHaveLength(1);
    expect(request).toHaveBeenCalledWith("/api/nodes/local/model-presets", expect.anything());
    expect(view.container.querySelector('[data-testid="ai-critical-dot"]')).not.toBeNull();
    await act(async () => pill.click());
    const popup = document.querySelector(".v3-cockpit-ai-popup")!;
    expect(popup.querySelector('[data-ai-state="not_authenticated"]')).not.toBeNull();
    const queuedLabel = pill.title;
    expect(queuedLabel).not.toBe("");
    expect(popup.textContent).toContain(queuedLabel);
    expect(popup.textContent).not.toContain("private@example.org");
    expect(popup.textContent).not.toContain("private.internal");
    await act(async () => stream.snapshot(snapshot("ok")));
    expect(popup.querySelector('[data-ai-state="authenticated"]')?.textContent).toContain("Claude");
    expect(popup.querySelector('[data-ai-state="not_authenticated"]')).toBeNull();
    expect(popup.textContent).not.toContain(queuedLabel);
    expect(view.container.querySelector<HTMLButtonElement>('button[data-ai-state="authenticated"]')?.title).toBe("");
    const settings = Array.from(popup.querySelectorAll("button")).at(-1)!;
    await act(async () => settings.click());
    expect(onOpenSettings).toHaveBeenCalledWith(isAdmin ? "coding_agents" : "nodes");
    expect(view.container.querySelector('button[data-ai-state="authenticated"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ai-critical-dot"]')).toBeNull();
    expect(request.mock.calls.filter(([url]) => String(url).endsWith("/model-presets"))).toHaveLength(1);
  } finally {
    await view.dispose();
  }
});

it("counts a queued card after its node preset lookup recovers", async () => {
  enableReactAct();
  vi.stubGlobal("EventSource", UsageStreamFixture);
  UsageStreamFixture.connections = [];
  useOrchestratorStore.setState({ nodes, connectionStatus: "connected" });
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ model_presets: [{ id: "custom-preset", backend: "claude" }] }));
  vi.stubGlobal("fetch", request);
  const view = createDomView();
  const cards = [queuedCard];
  function Probe() {
    const ai = useAiLiveness("viewer@example.org", true, cards);
    return ai && <AiLivenessPill status={ai} canManage onOpenSettings={vi.fn()} />;
  }
  try {
    await view.render(<Probe />);
    const [stream] = UsageStreamFixture.connections;
    const summary = snapshot("needs_relogin");
    await act(async () => stream.snapshot(summary));
    const pill = () => view.container.querySelector<HTMLButtonElement>('button[data-ai-state="not_authenticated"]');
    expect(pill()?.title).toBe("");
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => stream.snapshot({ ...summary, generatedAt: "2026-12-30T00:01:00Z" }));
    expect(request).toHaveBeenCalledTimes(2);
    expect(pill()?.title).not.toBe("");
    expect(pill()?.textContent).toContain("1");
  } finally {
    await view.dispose();
  }
});
