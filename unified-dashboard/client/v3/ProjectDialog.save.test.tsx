/**
 * @vitest-environment jsdom
 */

import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogFolder } from "@seosoyoung/soul-ui";

import { ProjectDialog } from "./ProjectDialog";
import { fetchProjectPageDetails, type ProjectPageSnapshot } from "./project-page-details";
import { createDomView } from "../tests/dom_test_helpers";

vi.mock("./project-page-details", async (importOriginal) => {
  const original = await importOriginal<typeof import("./project-page-details")>();
  return { ...original, fetchProjectPageDetails: vi.fn() };
});

vi.mock("./AgentNodeAssignmentFields", () => ({
  AgentNodeAssignmentFields: ({ nodeId, agentId, modelPreset, onNodeIdChange, onAgentIdChange, onModelPresetChange }: {
    nodeId: string; agentId: string; modelPreset: string;
    onNodeIdChange(value: string): void; onAgentIdChange(value: string): void; onModelPresetChange(value: string): void;
  }) => <div data-testid="assignment-fields">
    <input aria-label="노드" value={nodeId} onChange={(event) => onNodeIdChange(event.target.value)} />
    <input aria-label="에이전트" value={agentId} onChange={(event) => onAgentIdChange(event.target.value)} />
    <input aria-label="모델" value={modelPreset} onChange={(event) => onModelPresetChange(event.target.value)} />
  </div>,
}));

const folder: CatalogFolder = { status: "open", version: 1, archived: false, id: "amber", name: "앰버", sortOrder: 0, projectPageId: "amber-page" };
const snapshot: ProjectPageSnapshot = {
  page: { id: "amber-page", title: "앰버", daily_date: null, version: 1, archived: false, metadata: {}, created_at: "", updated_at: "" },
  blocks: [],
  stateVector: "",
  guidance: [{ blockId: "g", text: "근거와 함께 기록한다.", scope: "project" }],
  atomReferences: [],
  sessionDefaults: [{ blockId: "d", scope: "session", agentId: "agent-q", nodeId: "node-a", modelPreset: "preset-a" }],
};

describe("folder settings save", () => {
  let root: Root;

  beforeEach(() => {
    vi.mocked(fetchProjectPageDetails).mockResolvedValue(snapshot);
    ({ root } = createDomView());
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    document.body.replaceChildren();
  });

  const field = <T extends HTMLElement>(selector: string) => document.body.querySelector<T>(selector)!;
  const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>(".v3-succession-footer button")]
    .find((candidate) => candidate.textContent?.trim() === label)!;
  const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    flushSync(() => { setter.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); });
  };
  const render = (onSaveContext: ReturnType<typeof vi.fn>, onClose = vi.fn()) => flushSync(() => root.render(
    <ProjectDialog target={{ mode: "edit", folder }} folders={[folder]} onClose={onClose}
      onCreateIdentity={vi.fn()} onRename={vi.fn()} onSaveContext={onSaveContext} onSaved={vi.fn()} />,
  ));

  it("saves guidance for my home without exposing rename or reading People", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const rename = vi.fn();
    const home = { ...folder, kind:"home", parentFolderId:"people" };
    vi.mocked(fetchProjectPageDetails).mockClear();
    flushSync(() => root.render(<ProjectDialog target={{mode:"edit", folder:home}} folders={[home]}
      onClose={vi.fn()} onCreateIdentity={vi.fn()} onRename={rename} onSaveContext={save} onSaved={vi.fn()} />));
    await vi.waitFor(() => expect(field('textarea[aria-label="지침"]')).toBeTruthy());
    expect(field<HTMLInputElement>('input[value="앰버"]').readOnly).toBe(true);
    type(field<HTMLTextAreaElement>('textarea[aria-label="지침"]'), "Personal instructions");
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![2].guidance.text).toBe("Personal instructions");
    expect(rename).not.toHaveBeenCalled();
    expect(vi.mocked(fetchProjectPageDetails).mock.calls.map(call => call[0])).toEqual(["amber-page"]);
  });

  it("keeps the dialog and every typed value when saving fails", async () => {
    const onClose = vi.fn();
    render(vi.fn().mockRejectedValue(new Error("network down")), onClose);
    await vi.waitFor(() => expect(field('textarea[aria-label="지침"]')).toBeTruthy());
    type(field<HTMLTextAreaElement>('textarea[aria-label="지침"]'), "고친 지침");
    type(field<HTMLInputElement>('input[aria-label="에이전트"]'), "agent-u");
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(field('[role="alert"]').textContent).toContain("network down"));
    expect(onClose).not.toHaveBeenCalled();
    expect(field<HTMLTextAreaElement>('textarea[aria-label="지침"]').value).toBe("고친 지침");
    expect(field<HTMLInputElement>('input[aria-label="에이전트"]').value).toBe("agent-u");
    expect(button("저장").disabled).toBe(false);
  });

  it("keeps the draft and conflict notice while refreshing the rules version", async () => {
    const writes: unknown[] = [];
    let reads = 0;
    const request = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") {
        writes.push(JSON.parse(String(init.body)));
        return writes.length === 1 ? Response.json({}, { status: 409 }) : Response.json({ folder: { version: 3 } });
      }
      return Response.json({ settings: {}, version: ++reads, presetIds: [] });
    }) as typeof fetch;
    const onSaveContext = vi.fn().mockResolvedValue(undefined);
    flushSync(() => root.render(<ProjectDialog target={{ mode: "edit", folder }} folders={[folder]}
      onClose={vi.fn()} onCreateIdentity={vi.fn()} onRename={vi.fn()} onSaveContext={onSaveContext}
      onSaved={vi.fn()} request={request} />));
    const preset = () => [...document.body.querySelectorAll("button")].find(candidate =>
      candidate.textContent?.trim() === "independent-review@1");
    await vi.waitFor(() => expect(preset()).toBeTruthy());
    type(field<HTMLTextAreaElement>('textarea[aria-label="지침"]'), "Draft guidance");
    flushSync(() => preset()?.click());
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(reads).toBe(2));
    await vi.waitFor(() => expect(button("저장").disabled).toBe(false));
    const notice = field('[role="alert"]');
    const scroller = field('[data-slot="dialog-panel-scroll"]');
    expect(notice.textContent).toBeTruthy();
    expect(scroller.contains(notice)).toBe(false);
    expect(notice.compareDocumentPosition(scroller) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(field<HTMLTextAreaElement>('textarea[aria-label="지침"]').value).toBe("Draft guidance");
    expect(preset()?.getAttribute("aria-pressed")).toBe("true");
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(onSaveContext).toHaveBeenCalled());
    expect(writes).toMatchObject([{ expectedVersion: 1 }, { expectedVersion: 2 }]);
  });

  it("opens the folder automation tab lazily, keeps the basic form, and closes from its footer", async () => {
    const calls: string[] = [];
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://test.local");
      calls.push(`${url.pathname}${url.search}`);
      if (url.pathname.endsWith("/card-rules")) return Response.json({ settings: { cardRules: [] }, version: 1, presetIds: [] });
      if (url.pathname === "/api/settings/automation/catalog") return Response.json({
        schemaVersion: 1, events: [{ type: "card.work_failed", lineage: "inherit" }], facts: ["card.linkedAs"],
        actions: [{ type: "create_linked_card", terminal: false }], roles: ["triage"], presets: ["three-failures@1"],
        capabilities: { presetParameters: true, revisions: true, replay: true, killSwitch: true, folderBindings: true, cardReset: true, shadowMode: false, requireApproval: false, folderMaxHop: false },
      });
      if (url.pathname === "/api/settings/automation/rules") return Response.json({ rules: [] });
      if (url.pathname === "/api/settings/automation/kill-switch") return Response.json({ version: 1, global: false, folders: [], folderEntries: {}, folderId: "amber", folderEntry: null, stopped: false });
      if (url.pathname === "/api/settings/automation/folders/amber/bindings") return Response.json({ folderId: "amber", bindings: {}, version: 1 });
      if (url.pathname === "/api/agent-profiles") return Response.json({ profiles: [] });
      return Response.json({});
    }) as typeof fetch;
    const onClose = vi.fn();
    flushSync(() => root.render(<ProjectDialog target={{ mode: "edit", folder }} folders={[folder]}
      onClose={onClose} onCreateIdentity={vi.fn()} onRename={vi.fn()} onSaveContext={vi.fn().mockResolvedValue(undefined)}
      onSaved={vi.fn()} request={request} />));
    await vi.waitFor(() => expect(field('textarea[aria-label="지침"]')).toBeTruthy());
    expect(calls.some(path => path.includes("/api/settings/automation"))).toBe(false);
    const tab = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find(candidate => candidate.textContent?.trim() === label)!;
    flushSync(() => tab("자동화").click());
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="automation-workspace"]')).toBeTruthy());
    await vi.waitFor(() => expect(document.body.textContent).toContain("이 폴더 자동화 중지"));
    expect(calls.some(path => path === "/api/settings/automation/rules?folderId=amber")).toBe(true);
    expect(field('textarea[aria-label="지침"]')).toBeNull();
    expect(button("저장")).toBeUndefined();
    flushSync(() => button("닫기").click());
    expect(onClose).toHaveBeenCalledTimes(1);
    flushSync(() => tab("기본 설정").click());
    expect(field<HTMLTextAreaElement>('textarea[aria-label="지침"]')).toBeTruthy();
  });

  it("clears the model when the node changes and saves it that way", async () => {
    const onSaveContext = vi.fn().mockResolvedValue(undefined);
    render(onSaveContext);
    await vi.waitFor(() => expect(field<HTMLInputElement>('input[aria-label="모델"]')?.value).toBe("preset-a"));
    type(field<HTMLInputElement>('input[aria-label="노드"]'), "node-b");
    expect(field<HTMLInputElement>('input[aria-label="모델"]').value).toBe("");
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(onSaveContext).toHaveBeenCalled());
    expect(onSaveContext.mock.calls[0]![2].sessionDefaults).toEqual({ source: "own", nodeId: "node-b", agentId: "agent-q", modelPreset: "" });
  });
});
