/** @vitest-environment jsdom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UsageSummarySnapshot } from "@seosoyoung/soul-ui";
import { useUsageSummary, type UseUsageSummaryOptions } from "./useUsageSummary";
import { advance, createDomView } from "../tests/dom_test_helpers";

import { UsageStreamFixture } from "../tests/usage-stream-fixture";

const pasNode: UsageSummarySnapshot["nodes"][number] = {
  nodeId: "pas-node",
  fetchedAt: "2026-10-11T00:00:00.000Z",
  stale: false,
  staleSince: null,
  providers: {
    claude: {
      status: "auto",
      weeklyRemainingPercent: 73,
      weeklyResetAt: 1_900_000_000,
      shortRemainingPercent: null,
      shortResetAt: null,
      quotas: [],
    },
    codex: null,
    antigravity: null,
    opencode_go: null,
  },
};
const otherNode: UsageSummarySnapshot["nodes"][number] = {
  ...pasNode,
  nodeId: "other-node",
  providers: {
    ...pasNode.providers,
    claude: { ...pasNode.providers.claude!, weeklyRemainingPercent: 41 },
    codex: {
      status: "auto",
      weeklyRemainingPercent: 22,
      weeklyResetAt: null,
      shortRemainingPercent: null,
      shortResetAt: null,
      quotas: [],
    },
  },
};
const usage: UsageSummarySnapshot = {
  generatedAt: "2026-10-11T00:00:00.000Z",
  collectedAt: null,
  nodes: [pasNode, otherNode],
};

type Props = UseUsageSummaryOptions;
function Probe(props: Props) {
  const state = useUsageSummary(props);
  return <div>
    <output data-testid="state" data-load-state={state.loadState} data-loading={String(state.loading)}>
      <span data-gauge-count={state.gauges.length} />
      {state.node?.nodeId ?? "none"}:{state.gauges.map((gauge) => `${gauge.id}=${gauge.remainingPercent}`).join(",")}
    </output>
    <button type="button" onClick={state.retry}>retry</button>
  </div>;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  UsageStreamFixture.connections = [];
  vi.stubGlobal("EventSource", UsageStreamFixture);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  ({ container, root } = createDomView());
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function render(props: Props) {
  await act(async () => root.render(<Probe {...props} />));
}

function currentState() {
  return container.querySelector("[data-testid=state]") as HTMLOutputElement;
}

describe("useUsageSummary", () => {
  const initial = { enabled: true, nodeId: "pas-node", scopeKey: "account-a" };

  it("shares a single live stream and keeps node selection local", async () => {
    await act(async () => root.render(<><Probe {...initial} /><Probe {...initial} selectedNodeId="other-node" /></>));
    const [connection] = UsageStreamFixture.connections;
    expect(connection.url).toBe("/api/usage/stream");
    await act(async () => connection.snapshot(usage));
    const states = container.querySelectorAll("output");
    expect(states[0].textContent).toContain("pas-node:claude=73");
    expect(states[1].textContent).toContain("other-node:claude=41,codex=22");
    await advance(15 * 60 * 1000);
    expect(UsageStreamFixture.connections).toHaveLength(1);
    await render({ ...initial, selectedNodeId: "missing-node" });
    expect(currentState().textContent).toContain("pas-node:claude=73");
    await render({ ...initial, enabled: false });
    expect(UsageStreamFixture.connections.every(stream => stream.closed)).toBe(true);
  });

  it("retains usage on disconnect and clears it on scope changes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Offline")));
    await render(initial);
    const [connection] = UsageStreamFixture.connections;
    await act(async () => connection.snapshot(usage));
    expect(currentState().dataset.loadState).toBe("ready");
    await act(async () => connection.onerror?.());
    expect(connection.closed).toBe(true);
    expect(currentState().dataset.loadState).toBe("connectionError");
    expect(currentState().textContent).toContain("pas-node:claude=73");
    await advance(1000);
    const replacement = UsageStreamFixture.connections.at(-1)!;
    await act(async () => replacement.snapshot(usage));
    expect(currentState().dataset.loadState).toBe("ready");
    await render({ ...initial, scopeKey: "account-b" });
    expect(replacement.closed).toBe(true);
    await act(async () => replacement.snapshot(usage));
    expect(currentState().textContent).toBe("none:");
    const retry = container.querySelector("button")!;
    await act(async () => retry.click());
    await act(async () => UsageStreamFixture.connections.at(-1)!.snapshot(usage));
    expect(currentState().textContent).toContain("claude=73");
  });

  it("clears cached usage and stops reconnecting when auth expires", async () => {
    const request = vi.fn(async () => Response.json({ authenticated: false }));
    vi.stubGlobal("fetch", request);
    await render(initial);
    const [connection] = UsageStreamFixture.connections;
    await act(async () => connection.snapshot(usage));
    expect(currentState().textContent).toContain("claude=73");
    await act(async () => connection.onerror?.());
    expect(request).toHaveBeenCalledWith("/api/auth/status", expect.anything());
    expect(currentState().textContent).toBe("none:");
    expect(currentState().dataset.loadState).toBe("idle");
    await advance(30_000);
    expect(UsageStreamFixture.connections).toHaveLength(1);
  });
});
