/** @vitest-environment happy-dom */
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useNodes } from "../hooks/useNodes";
import { useOrchestratorStore } from "./orchestrator-store";
import { enableReactAct } from "../tests/dom_test_helpers";

it("keeps equal nodes and does not render the stream owner for node updates", async () => {
  const node = { nodeId: "a", host: "host", port: 1, status: "connected" as const, capabilities: { nested: true }, connectedAt: 1, sessionCount: 0 };
  useOrchestratorStore.setState({ nodes: new Map(), connectionStatus: "connecting" });
  class Source { onopen = null; onerror = null; addEventListener() {} close() {} }
  vi.stubGlobal("EventSource", Source);
  enableReactAct();
  const root = createRoot(document.createElement("div"));
  let commits = 0;
  function Probe() { useNodes(); return null; }
  await act(async () => root.render(<Profiler id="nodes" onRender={() => { commits++; }}><Probe /></Profiler>));
  await act(async () => useOrchestratorStore.getState().setNode(node));
  const first = useOrchestratorStore.getState().nodes;
  const afterChange = commits;
  await act(async () => useOrchestratorStore.getState().setNode(structuredClone(node)));
  expect(useOrchestratorStore.getState().nodes).toBe(first);
  expect(commits).toBe(afterChange);
  expect(afterChange).toBe(1);
  await act(async () => useOrchestratorStore.getState().setNode({ ...node, sessionCount: 1 }));
  expect(useOrchestratorStore.getState().nodes.get("a")?.sessionCount).toBe(1);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
