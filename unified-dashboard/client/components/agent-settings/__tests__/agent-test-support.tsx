import { createElement, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { expect, vi } from "vitest";

import { useAgentPortraitStore } from "@seosoyoung/soul-ui";

import { useOrchestratorStore } from "../../../store/orchestrator-store";
import { createDomView, jsonResponse, macrotasks, selectOptionSync, typeIntoSync, type DomView } from "../../../tests/dom_test_helpers";
import { AgentProfileEditorTab } from "../../AgentProfileEditorTab";
import { ConfigModal, type ConfigModalApi } from "../../ConfigModal";
import { ConfigModalFooter } from "../../config/ConfigModalFooter";
import { SettingsDraftContext, useSettingsDraftHost } from "../../config/settings-draft";

export type EditorCall = { url: string; method: string; body?: any };
export type EditorHandler = (call: EditorCall) => Response | Promise<Response> | undefined;

export const sampleProfile = {
  agent_id: "agent-s",
  name: "새마음",
  context_bundles: [] as string[],
  atom_contexts: [] as unknown[],
  effective_atom_contexts: [] as unknown[],
  default_preset: "preset-a",
  aliases: [] as unknown[],
  has_portrait: false,
  portrait: null,
  version: 3,
  backend: "claude",
  max_turns: 12,
  node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/a" }],
  created_at: "2026-08-07T00:00:00.000Z",
  updated_at: "2026-08-07T00:00:00.000Z",
};

export function connectNodes(...nodeIds: string[]) {
  useOrchestratorStore.setState({
    nodes: new Map(nodeIds.map((nodeId) => [nodeId, {
      nodeId, host: "127.0.0.1", port: 4105, status: "connected" as const, capabilities: {}, connectedAt: 1, sessionCount: 0,
    }])),
    connectionStatus: "connected",
  });
}

export function resetPortraits() {
  useAgentPortraitStore.setState({ loaded: false, etag: null, lastFetchedAt: 0, dictionary: new Map() });
}

export function stubEditorFetch({ profiles = [sampleProfile], bundles = [], handle }: {
  profiles?: unknown[];
  bundles?: unknown[];
  handle?: EditorHandler;
} = {}) {
  const calls: EditorCall[] = [];
  const request = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call: EditorCall = {
      url: String(input),
      method: init?.method ?? "GET",
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    };
    calls.push(call);
    const answered = await handle?.(call);
    if (answered) return answered;
    if (call.url === "/api/config/settings") return jsonResponse({ categories: [] });
    if (call.url === "/api/context-bundles") return jsonResponse({ bundles });
    if (call.url === "/api/agent-profiles") return jsonResponse({ profiles });
    if (call.url === "/api/admin/agent-categories") return jsonResponse({ agents: [], categories: [] });
    if (call.url.endsWith("/agents")) return jsonResponse({ agents: [] });
    if (call.url.endsWith("/model-presets")) return jsonResponse({ model_presets: [] });
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", request);
  return { calls, request: request as unknown as typeof fetch };
}

let view: DomView | undefined;

function createWideView() {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  return createDomView();
}

export async function openAgentSettings(
  request: typeof fetch = fetch,
  { onOpenChange = vi.fn() }: { onOpenChange?: (open: boolean) => void } = {},
) {
  view = createWideView();
  view.renderSync(createElement(ConfigModal, { open: true, initialTab: "agents", onOpenChange, api: { request } as ConfigModalApi }));
  await settle();
  return { onOpenChange };
}

function EditorWithFooter(props: ComponentProps<typeof AgentProfileEditorTab>) {
  const host = useSettingsDraftHost();
  return (
    <SettingsDraftContext.Provider value={host.channel}>
      <AgentProfileEditorTab {...props} />
      <ConfigModalFooter host={host} result={null} discardPrompt={false} onKeepEditing={() => {}} onDiscardAll={() => {}}
        hasChanges={false} saving={false} status={null} showSave={false} onClose={() => {}} onSave={() => {}} />
    </SettingsDraftContext.Provider>
  );
}

export function mountEditor(props: ComponentProps<typeof AgentProfileEditorTab> = {}) {
  view = createWideView();
  view.renderSync(createElement(EditorWithFooter, props));
  return view.container;
}

export async function renderEditor(tab?: string) {
  mountEditor();
  await settle();
  if (tab) {
    openTab(tab);
    await settle();
  }
}

export async function mountView(element: Parameters<DomView["renderSync"]>[0]) {
  view = createDomView();
  view.renderSync(element);
  await settle();
}

export function disposeAgentSettings() {
  view?.disposeSync();
  view = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export const settle = () => macrotasks(3);

export const editorRoot = () => document.body.querySelector<HTMLElement>('[data-testid="agent-profile-settings"]')!;
export const footer = () => document.body.querySelector<HTMLElement>('[data-slot="dialog-footer"]')!;
export const tabs = () => Array.from(editorRoot().querySelectorAll<HTMLButtonElement>('#agent-profile-tabs [role="tab"]'));

export function openTab(label: string) {
  const tab = tabs().find((candidate) => candidate.textContent === label);
  expect(tab, label).toBeDefined();
  flushSync(() => tab!.click());
}

export function agentRow(name: string): HTMLButtonElement {
  const row = Array.from(document.body.querySelectorAll<HTMLButtonElement>("aside [data-settings-list-row]"))
    .find((candidate) => candidate.textContent?.includes(name));
  expect(row, name).toBeDefined();
  return row!;
}

export const agentRows = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("aside [data-settings-list-row]"));
export const shownAgentName = () => editorRoot().querySelector('[data-testid="agent-profile-editor"] header h3')?.textContent;

export function button(label: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find((candidate) => candidate.textContent === label || candidate.getAttribute("aria-label") === label);
  expect(found, label).toBeDefined();
  return found!;
}

export function click(label: string, scope: ParentNode = document.body) {
  const target = button(label, scope);
  flushSync(() => target.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

export async function clickAndSettle(label: string, scope: ParentNode = document.body) {
  click(label, scope);
  await settle();
}

export const save = () => clickAndSettle("저장", footer());

export function field(label: string): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(input, label).not.toBeNull();
  return input!;
}

export const setInput = (label: string, value: string) => typeIntoSync(field(label), value);

export function setSelect(label: string, value: string) {
  const select = document.body.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  expect(select, label).not.toBeNull();
  selectOptionSync(select!, value);
}

export function choiceTrigger(label: string): HTMLButtonElement {
  const trigger = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(trigger, label).not.toBeNull();
  return trigger!;
}

export const choiceText = (label: string) => choiceTrigger(label).textContent ?? "";

const openPopupOptions = () =>
  Array.from(document.body.querySelectorAll<HTMLElement>('[data-slot="select-popup"]:not([data-closed]) [role="option"]'));

export async function openOptions(label: string): Promise<string[]> {
  flushSync(() => choiceTrigger(label).click());
  await settle();
  return openPopupOptions().map((option) => option.textContent ?? "");
}

export async function chooseOption(label: string, option: string) {
  await openOptions(label);
  const item = openPopupOptions().find((candidate) => candidate.textContent === option);
  expect(item, option).toBeDefined();
  const down = new MouseEvent("pointerdown", { bubbles: true });
  Object.defineProperty(down, "pointerType", { value: "touch" });
  flushSync(() => {
    item!.dispatchEvent(down);
    item!.click();
  });
  await settle();
  expect(choiceText(label)).toBe(option);
}
