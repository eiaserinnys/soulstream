/**
 * @vitest-environment happy-dom
 */
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jsonResponse } from "../../tests/dom_test_helpers";
import { loadPortraits, portraitList, portraitProfile, previewFor, profile, selectFile, stubObjectUrl } from "./__tests__/agent-test-fixtures";
import {
  agentRow, agentRows, click, connectNodes, disposeAgentSettings, editorRoot, footer, mountEditor,
  renderEditor, resetPortraits, save, stubEditorFetch,
} from "./__tests__/agent-test-support";

const editorImage = () => document.body.querySelector('[data-testid="agent-profile-editor"] [role="tabpanel"] img');
const placeholder = () => document.body.querySelector('[data-testid="profile-portrait-placeholder"]');
const status = () => footer().querySelector('[role="status"]')?.textContent;

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a");
});
afterEach(disposeAgentSettings);

describe("에이전트 초상", () => {
  it("shows the saved portrait in the list and form, and a placeholder for profiles without one", async () => {
    const withoutPortrait = { ...profile, agent_id: "agent-q", name: "라온빈" };
    loadPortraits(["agent-s", "old-sha"]);
    stubEditorFetch({ profiles: [portraitProfile, withoutPortrait] });
    await renderEditor();

    const expectedUrl = "/api/agent-portraits/agent-s?v=old-sha";
    expect(agentRow("새마음").querySelector("img")?.getAttribute("src")).toBe(expectedUrl);
    expect(agentRow("새마음").querySelector("img")?.getAttribute("alt")).toBe("새마음");
    expect(editorImage()?.getAttribute("src")).toBe(expectedUrl);
    expect(agentRow("라온빈").querySelector("img")).toBeNull();
    expect(agentRow("라온빈").textContent).toContain("라");

    flushSync(() => document.body.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(editorImage()).toBeNull();
    expect(placeholder()).not.toBeNull();

    flushSync(() => agentRow("라온빈").click());
    click("버리고 이동", footer());
    expect(editorImage()).toBeNull();
    expect(placeholder()).not.toBeNull();
  });

  it("previews a selected portrait immediately and uses the returned sha after saving", async () => {
    const { createObjectURL, revokeObjectURL } = stubObjectUrl("blob:selected-portrait");
    loadPortraits(["agent-s", "old-sha"]);
    const { calls } = stubEditorFetch({ profiles: [portraitProfile], handle: ({ url, method }) => {
      if (url === "/api/agent-portraits" && method === "GET") return jsonResponse(portraitList(["agent-s", "new-sha"]));
      if (method === "PUT" && url === "/api/agent-portraits/agent-s") {
        return jsonResponse(portraitList(["agent-s", "new-sha"]).portraits[0]);
      }
      if (method === "PUT") return jsonResponse({ ...portraitProfile, version: 4 });
      return undefined;
    } });
    await renderEditor();

    const fileInput = document.body.querySelector<HTMLInputElement>('input[aria-label="초상화"]');
    expect(fileInput).not.toBeNull();
    const file = new File(["new image"], "new.png", { type: "image/png" });
    await selectFile(fileInput!, file);
    expect(createObjectURL).toHaveBeenCalledWith(file);
    expect(editorImage()?.getAttribute("src")).toBe("blob:selected-portrait");

    await save();
    await vi.waitFor(() => expect(status()).toContain("프로필을 저장했습니다."));
    const lines = calls.map((call) => `${call.method} ${call.url}`);
    expect(lines).toContain("PUT /api/agent-portraits/agent-s");
    expect(lines).toContain("GET /api/agent-portraits");
    await vi.waitFor(() => {
      expect(editorImage()?.getAttribute("src")).toBe("/api/agent-portraits/agent-s?v=new-sha");
      expect(agentRow("새마음").querySelector("img")?.getAttribute("src")).toBe("/api/agent-portraits/agent-s?v=new-sha");
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:selected-portrait");
    });
  });

  it("uploads and deletes the portrait of a node-only YAML agent through the central store", async () => {
    stubObjectUrl("blob:yaml-portrait");
    loadPortraits(["agent-s", "old-sha"]);
    const requests: string[] = [];
    let listed = portraitList(["agent-s", "old-sha"]);
    const handle = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "yaml-agent", name: "YAML 에이전트", source: "yaml" }] });
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/context-preview")) return jsonResponse(previewFor([]));
      if (url.endsWith("/model-presets")) return jsonResponse({ model_presets: [] });
      if (url === "/api/agent-portraits" && !init?.method) return jsonResponse(listed);
      if (init?.method === "PUT" && url === "/api/agent-portraits/yaml-agent") {
        listed = portraitList(["agent-s", "old-sha"], ["yaml-agent", "yaml-sha"]);
        return jsonResponse(listed.portraits[1]);
      }
      if (init?.method === "DELETE" && url === "/api/agent-portraits/yaml-agent") {
        listed = portraitList(["agent-s", "old-sha"]);
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ profiles: [profile] });
    };
    vi.stubGlobal("fetch", vi.fn(handle));
    mountEditor({ request: handle as typeof fetch });
    await vi.waitFor(() => expect(agentRows().filter((row) => row.textContent?.includes("YAML 에이전트"))).toHaveLength(1));
    flushSync(() => agentRow("YAML 에이전트").click());
    await vi.waitFor(() => expect(placeholder()).not.toBeNull());

    expect(editorRoot().querySelector('input[type="checkbox"]')).toBeNull();
    expect(footer().textContent).not.toContain("저장");

    const fileInput = editorRoot().querySelector<HTMLInputElement>('input[aria-label="초상화"]')!;
    await selectFile(fileInput, new File(["png"], "p.png", { type: "image/png" }));
    expect(editorImage()?.getAttribute("src")).toBe("blob:yaml-portrait");
    await save();
    await vi.waitFor(() => expect(status()).toContain("초상화를 저장했습니다."));
    expect(requests).toContain("PUT /api/agent-portraits/yaml-agent");
    expect(requests.filter(request => request === "GET /api/agent-portraits").length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(editorImage()?.getAttribute("src")).toBe("/api/agent-portraits/yaml-agent?v=yaml-sha"));
    expect(requests.some(request => request.startsWith("PUT /api/agent-profiles"))).toBe(false);

    flushSync(() => editorRoot().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await save();
    await vi.waitFor(() => expect(requests).toContain("DELETE /api/agent-portraits/yaml-agent"));
    await vi.waitFor(() => expect(placeholder()).not.toBeNull());
  });
});
