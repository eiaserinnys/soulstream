/**
 * @vitest-environment happy-dom
 */
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jsonResponse } from "../../tests/dom_test_helpers";
import { assemblyRoutes, bundledProfile, bundles, profile, sampleContext } from "./__tests__/agent-test-fixtures";
import {
  button, click, clickAndSettle, connectNodes, disposeAgentSettings, field, footer, openTab, renderEditor,
  resetPortraits, save, setInput, setSelect, settle, stubEditorFetch,
} from "./__tests__/agent-test-support";

const status = () => footer().querySelector('[role="status"]')?.textContent;
const placed = <T extends object>(value: T) => ({ ...value, node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/a" }] });

async function openAssemblyRow() {
  await clickAndSettle("조립 결과 보기");
  flushSync(() => document.body.querySelector<HTMLButtonElement>('[data-testid="agent-assembly-nodes"] [data-node-id="node-a"] button[aria-expanded]')!.click());
  await settle();
}

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a");
});
afterEach(disposeAgentSettings);

describe("에이전트 지침과 저장", () => {
  it("offers the way to where context bundles are edited", async () => {
    stubEditorFetch({ bundles, profiles: [profile] });
    await renderEditor("지침");

    expect(button("번들 관리").disabled).toBe(false);
  });

  it("saves the edited profile with its optimistic version and preserved conditions", async () => {
    const { calls } = stubEditorFetch({ profiles: [profile], handle: ({ method }) =>
      method === "PUT" ? jsonResponse({ ...profile, name: "새 이름", version: 4 }) : undefined });
    await renderEditor();

    setInput("이름", "새 이름");
    await save();

    expect(calls.find((call) => call.method === "PUT")).toMatchObject({
      url: "/api/agent-profiles/agent-s",
      body: { name: "새 이름", expected_version: 3, atom_contexts: [sampleContext] },
    });
    expect(status()).toBe("프로필을 저장했습니다.");
  });

  it("starts a new profile with an empty bundle list", async () => {
    const created = { ...profile, agent_id: "new-agent", name: "새 에이전트", atom_contexts: [], effective_atom_contexts: [], version: 1 };
    const { calls } = stubEditorFetch({ bundles, profiles: [profile], handle: ({ method }) => method === "PUT" ? jsonResponse(created) : undefined });
    await renderEditor();
    click("새 에이전트");
    setInput("에이전트 ID", "new-agent");
    setInput("이름", "새 에이전트");
    await save();
    expect(calls.find((call) => call.method === "PUT")?.body?.context_bundles).toEqual([]);
  });

  it("preserves three bundle references when only the profile name changes", async () => {
    let persistedBundles = [...bundledProfile.context_bundles];
    const { calls } = stubEditorFetch({ bundles, profiles: [bundledProfile], handle: ({ url, method, body }) => {
      if (method === "PUT") {
        persistedBundles = Array.isArray(body.context_bundles) ? body.context_bundles as string[] : [];
        return jsonResponse({
          ...bundledProfile,
          name: body.name,
          context_bundles: persistedBundles,
          effective_atom_contexts: [
            ...persistedBundles.flatMap((id) => bundles.find((bundle) => bundle.bundle_id === id)?.atom_contexts ?? []),
            ...profile.atom_contexts,
          ],
          version: 4,
        });
      }
      if (url === "/api/agent-profiles/agent-s") {
        return jsonResponse({ ...bundledProfile, name: "새 이름", context_bundles: persistedBundles, version: 4 });
      }
      return undefined;
    } });
    await renderEditor();

    setInput("이름", "새 이름");
    await save();

    expect(calls.find((call) => call.method === "PUT")).toMatchObject({
      url: "/api/agent-profiles/agent-s",
      body: { name: "새 이름", context_bundles: ["common-rules", "coding", "human-facing"], expected_version: 3 },
    });
    expect(status()).toBe("프로필을 저장했습니다.");
    const afterSave = await (await fetch("/api/agent-profiles/agent-s")).json() as typeof bundledProfile;
    expect(afterSave.context_bundles).toEqual(["common-rules", "coding", "human-facing"]);
  });

  it("updates assembly order and request when bundle references change", async () => {
    const { calls } = stubEditorFetch({ bundles, profiles: [placed(bundledProfile)], handle: (call) => assemblyRoutes(call)
      ?? (call.method === "PUT" ? jsonResponse({ ...bundledProfile, version: 4 }) : undefined) });
    await renderEditor("지침");
    click("common-rules 아래로");
    click("human-facing 제거");
    setSelect("추가할 번들", "windows-host");
    click("번들 추가");
    await openAssemblyRow();
    const assembly = document.body.querySelector('[data-testid="agent-context-assembly"]')!;
    const rows = Array.from(assembly.querySelectorAll("button")).filter(button => button.textContent?.includes("깊이"));
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining("coding"), expect.stringContaining("common-rules"),
      expect.stringContaining("windows-host"), expect.stringContaining("프로필"),
    ]);
    expect(assembly.textContent).toContain("os: windows");
    expect(calls.filter(call => call.url.includes("context-preview")).at(-1)?.body?.atom_contexts)
      .toEqual([bundles[1]!.atom_contexts[0], bundles[0]!.atom_contexts[0], bundles[3]!.atom_contexts[0], profile.atom_contexts[0]]);
    await save();
    expect(calls.find(call => call.url === "/api/agent-profiles/agent-s")?.body?.context_bundles)
      .toEqual(["coding", "common-rules", "windows-host"]);
  });

  it("explains optimistic version conflicts without discarding the draft", async () => {
    stubEditorFetch({ profiles: [profile], handle: ({ method }) => method === "PUT"
      ? jsonResponse({ code: "agent_profile_version_conflict", detail: "Agent profile changed" }, 409)
      : undefined });
    await renderEditor();

    setInput("이름", "충돌할 초안");
    await save();

    expect(footer().textContent).toContain("다른 사용자가 먼저 수정했습니다.");
    expect(footer().textContent).toContain("최신 버전 다시 불러오기");
    expect(field("이름").value).toBe("충돌할 초안");
  });

  it("assembles the current spec and shows title, status and character counts", async () => {
    const { calls } = stubEditorFetch({ profiles: [placed(profile)], handle: assemblyRoutes });
    await renderEditor();
    openTab("지침");
    await settle();
    expect(calls.filter(call => call.url.includes("context-preview"))).toHaveLength(0);
    click("조립 결과 보기");
    await vi.waitFor(() => expect(calls.filter(call => call.url.includes("context-preview"))).toHaveLength(1));
    expect(calls.find(call => call.url.includes("context-preview"))).toMatchObject({ url: "/api/nodes/node-a/agents/context-preview", body: {
      atom_contexts: profile.atom_contexts, session: { source: "browser", backend: "claude", agent: "agent-s" },
    } });
    flushSync(() => document.body.querySelector<HTMLButtonElement>('[data-testid="agent-assembly-nodes"] [data-node-id="node-a"] button[aria-expanded]')!.click());
    await vi.waitFor(() => expect(document.querySelector('[data-testid="agent-context-assembly"]')?.textContent).toContain("운영 지침"));
    const assembly = document.body.querySelector('[data-testid="agent-context-assembly"]')!;
    expect(assembly.textContent).toContain("345자");
    expect(assembly.textContent).not.toContain("87");
    const row = Array.from(assembly.querySelectorAll("button")).find(item => item.textContent?.includes("운영 지침"));
    expect(row).toBeDefined();
    expect(row!.hasAttribute("aria-expanded")).toBe(false);
    flushSync(() => row!.click());
    expect(document.body.textContent).toContain("345자");
    expect(document.body.textContent).not.toContain("예상 87 토큰");
  });
});
