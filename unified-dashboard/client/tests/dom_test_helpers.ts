import { act, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { expect, vi } from "vitest";

export function enableReactAct(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}

export interface DomView {
  container: HTMLDivElement;
  root: Root;
  render(node: ReactNode): Promise<void>;
  renderSync(node: ReactNode): void;
  dispose(): Promise<void>;
  disposeSync(): void;
}

export function createDomView(): DomView {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  return {
    container,
    root,
    render: async (node) => { await act(async () => root.render(node)); },
    renderSync: (node) => flushSync(() => root.render(node)),
    dispose: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
    disposeSync: () => {
      flushSync(() => root.unmount());
      container.remove();
    },
  };
}

export async function macrotasks(turns: number): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

export async function settle(turns = 1): Promise<void> {
  await act(async () => { await macrotasks(turns); });
}

export async function settleTicks(turns: number): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < turns; turn += 1) {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

export async function advance(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

export async function click(element: HTMLElement): Promise<void> {
  await act(async () => element.click());
}

export function clickSync(element: HTMLElement): void {
  flushSync(() => element.click());
}

export function buttonByText(label: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function assignValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => assignValue(element, value));
}

export function typeIntoSync(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  flushSync(() => assignValue(element, value));
}

export function selectOptionSync(element: HTMLSelectElement, value: string): void {
  flushSync(() => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export async function waitFor(
  assertion: () => void,
  step: () => Promise<unknown> = () => macrotasks(1),
  attempts = 40,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await step();
    }
  }
  throw lastError;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export function findButton(label: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent === label);
}

export function findButtonContaining(label: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.includes(label));
}

export function clickButtonSync(label: string): void {
  const target = findButton(label);
  expect(target, label).toBeDefined();
  clickSync(target!);
}
