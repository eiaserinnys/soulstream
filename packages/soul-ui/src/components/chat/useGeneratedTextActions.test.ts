/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatInput, type ChatInputProps } from "../ChatInput";
import { createChatSessionStore, useDashboardStore } from "../../stores/dashboard-store";
import { ChatStoreScopeProvider } from "../../stores/chat-store-scope";
import type { ChatUiComposerHandle } from "../chat-ui/chat-ui-composer";
import type { UseChatInputSendArgs } from "./useChatInputSend";

const sendState = vi.hoisted(() => ({ send: vi.fn(), args: null as UseChatInputSendArgs | null }));
vi.mock("./useChatInputSend", () => ({ useChatInputSend: (args: UseChatInputSendArgs) => {
  sendState.args = args;
  return { send: sendState.send, retry: vi.fn(), reset: vi.fn(), error: null };
} }));
vi.mock("../../hooks/useFileUpload", () => ({ useFileUpload: () => ({
  files: [], isUploading: false, isReady: true, addFiles: vi.fn(), removeFile: vi.fn(), resetLocal: vi.fn(), restoreUploadedFiles: vi.fn(), uploadedPaths: [],
}) }));
vi.mock("../LiquidGlassProvider", () => ({ useGlassSurface: () => false }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let handle: ChatUiComposerHandle | null;
let scope: ReturnType<typeof createChatSessionStore>;
const register = (value: ChatUiComposerHandle | null) => { handle = value; };
const editor = () => host.querySelector<HTMLTextAreaElement>("textarea")!;

async function render(disabled = false) {
  await act(async () => root.render(
    createElement(ChatStoreScopeProvider, { scope },
      createElement<ChatInputProps>(ChatInput, {
        fileUploadUrl: "/fixture/upload",
        additionalDisabled: disabled,
        registerGeneratedTextActions: register,
      }),
    ),
  ));
}

async function edit(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor(), text);
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  useDashboardStore.getState().reset();
  scope = createChatSessionStore("s1");
  handle = null;
  sendState.send.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
});

afterEach(() => { act(() => root.unmount()); host.remove(); });

it("inserts a reference token at the end with one separating space and moves focus to the end", async () => {
  await act(async () => expect(handle!.insertReference("s1", "#2742")).toBe(true));
  expect(editor().value).toBe("#2742 ");
  expect(document.activeElement).toBe(editor());
  expect(editor().selectionStart).toBe(editor().value.length);
  expect(editor().selectionEnd).toBe(editor().value.length);

  await edit("확인");
  await act(async () => expect(handle!.insertReference("s1", "#2742")).toBe(true));
  expect(editor().value).toBe("확인 #2742 ");

  await edit("확인 ");
  await act(async () => expect(handle!.insertReference("s1", "#27")).toBe(true));
  expect(editor().value).toBe("확인 #27 ");
  expect(document.activeElement).toBe(editor());
  expect(editor().selectionEnd).toBe(editor().value.length);
});

it("does not duplicate a reference token that already exists at a word boundary", async () => {
  await edit("#2742 확인");
  await act(async () => expect(handle!.insertReference("s1", "#2742")).toBe(false));
  expect(editor().value).toBe("#2742 확인");

  await act(async () => expect(handle!.insertReference("s1", "#27")).toBe(true));
  expect(editor().value).toBe("#2742 확인 #27 ");

  await edit("#27 메모");
  await act(async () => expect(handle!.insertReference("s1", "#2742")).toBe(true));
  expect(editor().value).toBe("#27 메모 #2742 ");
});

it("rejects unavailable targets, disabled editors and empty tokens", async () => {
  expect(handle!.insertReference("s2", "#2742")).toBe(false);
  expect(handle!.insertReference("s1", "")).toBe(false);
  expect(handle!.insertReference("s1", "   ")).toBe(false);
  expect(editor().value).toBe("");

  await render(true);
  expect(handle!.insertReference("s1", "#2742")).toBe(false);
  expect(editor().value).toBe("");
});

it("keeps appendGeneratedText behavior unchanged", async () => {
  await edit("  쓰던 글");
  await act(async () => expect(handle!.appendGeneratedText("s1", "생성 글")).toEqual({ ok: true }));
  expect(editor().value).toBe("  쓰던 글\n\n생성 글");
  expect(document.activeElement).toBe(editor());
  expect(editor().selectionEnd).toBe(editor().value.length);
  expect(sendState.send).not.toHaveBeenCalled();
});
