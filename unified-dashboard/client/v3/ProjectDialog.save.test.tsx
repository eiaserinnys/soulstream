/**
 * @vitest-environment jsdom
 */

import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogFolder } from "@seosoyoung/soul-ui";

import { ProjectDialog } from "./ProjectDialog";
import { fetchProjectPageDetails, type ProjectPageSnapshot } from "./project-page-details";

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
  sessionDefaults: [{ blockId: "d", scope: "session", agentId: "roselin", nodeId: "node-a", modelPreset: "preset-a" }],
};

describe("folder settings save", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.mocked(fetchProjectPageDetails).mockResolvedValue(snapshot);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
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

  it("keeps the dialog and every typed value when saving fails", async () => {
    const onClose = vi.fn();
    render(vi.fn().mockRejectedValue(new Error("network down")), onClose);
    await vi.waitFor(() => expect(field('textarea[aria-label="지침"]')).toBeTruthy());
    type(field<HTMLTextAreaElement>('textarea[aria-label="지침"]'), "고친 지침");
    type(field<HTMLInputElement>('input[aria-label="에이전트"]'), "utonium");
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(field('[role="alert"]').textContent).toContain("network down"));
    expect(onClose).not.toHaveBeenCalled();
    expect(field<HTMLTextAreaElement>('textarea[aria-label="지침"]').value).toBe("고친 지침");
    expect(field<HTMLInputElement>('input[aria-label="에이전트"]').value).toBe("utonium");
    expect(button("저장").disabled).toBe(false);
  });

  it("clears the model when the node changes and saves it that way", async () => {
    const onSaveContext = vi.fn().mockResolvedValue(undefined);
    render(onSaveContext);
    await vi.waitFor(() => expect(field<HTMLInputElement>('input[aria-label="모델"]')?.value).toBe("preset-a"));
    type(field<HTMLInputElement>('input[aria-label="노드"]'), "node-b");
    expect(field<HTMLInputElement>('input[aria-label="모델"]').value).toBe("");
    flushSync(() => button("저장").click());
    await vi.waitFor(() => expect(onSaveContext).toHaveBeenCalled());
    expect(onSaveContext.mock.calls[0]![2].sessionDefaults).toEqual({ source: "own", nodeId: "node-b", agentId: "roselin", modelPreset: "" });
  });
});
