/**
 * @vitest-environment happy-dom
 */
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOrchestratorStore } from "../../store/orchestrator-store";
import { jsonResponse } from "../../tests/dom_test_helpers";
import { MCP_PREVIEW, mcpConfig, profile } from "./__tests__/agent-test-fixtures";
import {
  agentRow, connectNodes, disposeAgentSettings, editorRoot, mountEditor, renderEditor, resetPortraits,
  settle, stubEditorFetch, tabs,
} from "./__tests__/agent-test-support";

const shownAgentLine = () => editorRoot().querySelector('[data-testid="agent-profile-editor"] header p')?.textContent;

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a");
});
afterEach(disposeAgentSettings);

describe("에이전트 노드 조회와 MCP", () => {
  it("opens the MCP tab for a node-only YAML agent and keeps its overview tab for the portrait", async () => {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "yaml-agent", name: "YAML 에이전트", source: "yaml" }] });
      if (url === "/api/mcp/config") return jsonResponse(mcpConfig("node-a"));
      if (url.includes("/preview?")) return jsonResponse(MCP_PREVIEW);
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/model-presets")) return jsonResponse({ model_presets: [] });
      return jsonResponse({ profiles: [profile] });
    });
    mountEditor({ request: request as typeof fetch, initialMcpTarget: { agentId: "yaml-agent", nodeId: "node-a" } });
    await vi.waitFor(() => expect(document.body.textContent).toContain("로컬 설정 사용 중"));
    expect(tabs().find((tab) => tab.textContent === "개요")?.disabled).toBe(false);
    expect(request).toHaveBeenCalledWith("/api/mcp/agents/yaml-agent/preview?node_id=node-a", expect.any(Object));
  });

  it("shows an explicit notice on the MCP tab when no node is connected", async () => {
    useOrchestratorStore.setState({ nodes: new Map() });
    stubEditorFetch({ profiles: [profile], handle: ({ url }) => url === "/api/mcp/config" ? jsonResponse(mcpConfig()) : undefined });
    await renderEditor("MCP");
    expect(document.body.textContent).toContain("MCP를 중앙에서 관리하는 노드가 없습니다.");
    expect(document.body.textContent).not.toContain("미리보기를 불러오는 중");
  });

  it.each(["slow", "unavailable", "missing"])("keeps the requested agent for %s node lookup", async mode => {
    let release: (response: Response) => void = () => {};
    const target = mode === "missing" ? "ghost-agent" : "yaml-worker";
    const previews: string[] = [];
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/agent-profiles") return jsonResponse({ profiles: [profile] });
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/agents")) {
        if (mode === "slow") return new Promise<Response>(resolve => { release = resolve; });
        return mode === "unavailable" ? jsonResponse({}, 503) : jsonResponse({ agents: [] });
      }
      if (url === "/api/mcp/config") return jsonResponse(mcpConfig("node-a"));
      if (url.includes("/preview?")) { previews.push(url); return jsonResponse(MCP_PREVIEW); }
      return jsonResponse({});
    });
    const container = mountEditor({ request: request as typeof fetch, initialMcpTarget: { agentId: target, nodeId: "node-a" } });
    await settle();
    expect(shownAgentLine()).toContain(target);
    expect(previews.every(url => url.includes(`/${target}/`))).toBe(true);
    if (mode === "slow") expect(container.querySelector('[data-testid="agent-mcp-nodes"] [data-node-id="node-a"]')).not.toBeNull();
    if (mode === "slow") { release(jsonResponse({ agents: [{ id: "yaml-worker", name: "YAML 작업자", source: "yaml" }] })); await settle(); }
    await vi.waitFor(() => expect(previews.some(url => url.includes(`/${target}/`))).toBe(true));
    expect(shownAgentLine()).toContain(target);
    expect(previews.every(url => url.includes(`/${target}/`))).toBe(true);
  });

  it("applies the navigation target once when a manually selected agent changes nodes", async () => {
    connectNodes("node-a", "node-b");
    const previews: string[] = [];
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/agent-profiles") return jsonResponse({ profiles: [profile] });
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "yaml-worker", name: "YAML 작업자", source: "yaml" }] });
      if (url === "/api/mcp/config") return jsonResponse(mcpConfig("node-a", "node-b"));
      if (url.includes("/preview?")) { previews.push(url); return jsonResponse(MCP_PREVIEW); }
      return jsonResponse({});
    });
    mountEditor({ request: request as typeof fetch, initialMcpTarget: { agentId: "yaml-worker", nodeId: "node-a" } });
    await vi.waitFor(() => expect(previews.some(url => url.includes("/yaml-worker/"))).toBe(true));
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("node-a MCP 프로필"));
    flushSync(() => agentRow("새마음").click());
    await settle();
    const toggle = (nodeId: string) =>
      document.body.querySelector<HTMLButtonElement>(`[data-testid="agent-mcp-nodes"] [data-node-id="${nodeId}"] button[aria-expanded]`)!;
    expect([toggle("node-a"), toggle("node-b")].map(item => item.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
    expect(previews.some(url => url.includes("/agent-s/"))).toBe(false);
    flushSync(() => toggle("node-b").click());
    await vi.waitFor(() => expect(previews.some(url => url.includes("/agent-s/preview?node_id=node-b"))).toBe(true));
    flushSync(() => toggle("node-a").click());
    await vi.waitFor(() => expect(previews.filter(url => url.includes("/agent-s/preview?node_id=node-a")).length).toBe(1));
    expect(previews.filter(url => url.includes("/yaml-worker/")).length).toBe(1);
  });
});
