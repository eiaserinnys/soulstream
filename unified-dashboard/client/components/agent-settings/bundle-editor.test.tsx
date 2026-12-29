/**
 * @vitest-environment happy-dom
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { jsonResponse } from "../../tests/dom_test_helpers";
import { ContextBundleSettingsTab } from "../ContextBundleSettingsTab";
import { bundledProfile, bundles, profile } from "./__tests__/agent-test-fixtures";
import {
  click, clickAndSettle, connectNodes, disposeAgentSettings, field, mountView, resetPortraits, setInput, stubEditorFetch,
} from "./__tests__/agent-test-support";

const renderBundles = () => mountView(createElement(ContextBundleSettingsTab));

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a");
});
afterEach(disposeAgentSettings);

describe("컨텍스트 번들 편집기", () => {
  it("keeps an unsaved bundle draft while the overview is open", async () => {
    stubEditorFetch({ bundles, profiles: [profile] });
    await renderBundles();
    click("coding");
    setInput("설명", "저장 전 초안");
    click("한눈에");
    click("← 번들 편집으로");
    expect(field("설명").value).toBe("저장 전 초안");
  });

  it("creates, edits and deletes a bundle with applies_when fields", async () => {
    let stored = [...bundles];
    const writes: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    stubEditorFetch({ profiles: [profile], handle: ({ url, method, body }) => {
      if (url === "/api/context-bundles" && method === "GET") return jsonResponse({ bundles: stored });
      if (url.startsWith("/api/context-bundles/") && method === "PUT") {
        writes.push({ url, method, body });
        const bundle_id = decodeURIComponent(url.split("/").pop() ?? "");
        const previous = stored.find((bundle) => bundle.bundle_id === bundle_id);
        const saved = {
          bundle_id,
          description: body.description as string,
          atom_contexts: body.atom_contexts as typeof bundles[0]["atom_contexts"],
          version: (previous?.version ?? 0) + 1,
          created_at: previous?.created_at ?? "2026-09-29T00:00:00.000Z",
          updated_at: "2026-09-29T00:00:00.000Z",
        };
        stored = [...stored.filter((bundle) => bundle.bundle_id !== bundle_id), saved];
        return jsonResponse(saved);
      }
      if (url.startsWith("/api/context-bundles/") && method === "DELETE") {
        writes.push({ url, method, body });
        stored = stored.filter((bundle) => bundle.bundle_id !== decodeURIComponent(url.split("/").pop() ?? ""));
        return new Response(null, { status: 204 });
      }
      return undefined;
    } });
    await renderBundles();
    click("새 번들");
    setInput("번들 ID", "new-bundle");
    setInput("설명", "새 번들");
    click("소스 추가");
    setInput("Atom node UUID", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    setInput("조건 · OS", "linux, windows");
    setInput("조건 · 백엔드", "codex");
    setInput("조건 · 카드 역할", "assignee");
    setInput("조건 · 폴더 ID", "folder-a");
    await clickAndSettle("번들 저장");

    expect(writes[0]).toMatchObject({
      url: "/api/context-bundles/new-bundle",
      method: "PUT",
      body: {
        description: "새 번들",
        expected_version: null,
        atom_contexts: [{
          node_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          applies_when: { os: ["linux", "windows"], backend: ["codex"], card_role: ["assignee"], folder_id: ["folder-a"] },
        }],
      },
    });
    expect(document.body.querySelector('button[aria-label="new-bundle"]')).not.toBeNull();
    setInput("설명", "수정한 번들");
    await clickAndSettle("번들 저장");
    expect(writes[1]?.body).toMatchObject({ description: "수정한 번들", expected_version: 1 });
    await clickAndSettle("번들 삭제");
    expect(writes[2]).toMatchObject({
      url: "/api/context-bundles/new-bundle",
      method: "DELETE",
      body: { expected_version: 2 },
    });
    expect(document.body.querySelector('button[aria-label="new-bundle"]')).toBeNull();
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("번들을 삭제했습니다.");
  });

  it("shows referencing profiles when bundle deletion is rejected", async () => {
    const rejection = { detail: "Context bundle is referenced by agent profiles", referenced_by: ["agent-s", "agent-q"] };
    stubEditorFetch({ bundles, profiles: [bundledProfile], handle: ({ method }) =>
      method === "DELETE" ? jsonResponse(rejection, 409) : undefined });
    await renderBundles();
    click("coding");
    await clickAndSettle("번들 삭제");
    expect(document.body.querySelector('[role="alert"]')?.textContent)
      .toContain("agent-s, agent-q");
  });

  it("keeps an edited bundle draft on version conflict", async () => {
    stubEditorFetch({ bundles, profiles: [profile], handle: ({ method }) => method === "PUT"
      ? jsonResponse({ code: "context_bundle_version_conflict", detail: "Context bundle changed" }, 409)
      : undefined });
    await renderBundles();
    click("coding");
    setInput("설명", "충돌할 초안");
    await clickAndSettle("번들 저장");
    expect(document.body.querySelector('[role="alert"]')?.textContent)
      .toContain("다른 사용자가 먼저 수정했습니다.");
    expect(document.body.textContent).toContain("최신 버전 다시 불러오기");
    expect(field("설명").value).toBe("충돌할 초안");
  });

  it("moves focus the same way when atom sources are added or deleted in the bundle editor", async () => {
    stubEditorFetch({ profiles: [profile] });
    await renderBundles();
    click("새 번들");
    const focused = () => document.activeElement as HTMLElement;
    const sources = () => document.body.querySelectorAll('input[aria-label="Atom node UUID"]');

    click("소스 추가");
    expect(focused()).toBe(sources()[0]);
    click("소스 추가");
    expect(focused()).toBe(sources()[1]);
    click("Atom 컨텍스트 1 삭제");
    expect(focused()).toBe(sources()[0]);
    click("Atom 컨텍스트 1 삭제");
    expect(focused().textContent).toBe("소스 추가");
  });
});
