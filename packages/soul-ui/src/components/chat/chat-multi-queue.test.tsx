/**
 * @vitest-environment happy-dom
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SoulSSEEvent } from "../../shared/types";
import { failChatDelivery } from "../../stores/chat-outbox";
import { useDashboardStore } from "../../stores/dashboard-store";
import { PendingMessageBubble } from "./PendingMessageBubble";
import { useChatInputSend, type UseChatInputSendArgs, type UseChatInputSendResult } from "./useChatInputSend";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let api: UseChatInputSendResult;
let root: Root;
let container: HTMLDivElement;
let bodies: Record<string, unknown>[];
let answers: (() => void)[];

const args: UseChatInputSendArgs = {
  activeSessionKey: "session",
  isFinished: false,
  uploadedPaths: [],
  uploadedAttachments: [],
  getPendingChatSend: (sessionId, id) => useDashboardStore.getState().pendingChatSends[sessionId]?.find(item => item.id === id),
  setPendingChatSend: (sessionId, pending) => useDashboardStore.getState().setPendingChatSend(sessionId, pending),
  removePendingChatSend: (sessionId, id) => useDashboardStore.getState().removePendingChatSend(sessionId, id),
  clearDraft: () => {},
  setActiveSession: () => {},
  onAfterSend: () => {},
};
const queued = () => useDashboardStore.getState().pendingChatSends.session ?? [];

function Harness() {
  api = useChatInputSend(args);
  return null;
}

async function sendTwice() {
  await act(async () => { void api.send("same words"); void api.send("same words"); });
}

beforeEach(() => {
  useDashboardStore.getState().reset();
  useDashboardStore.getState().setActiveSession("session");
  bodies = [];
  answers = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Promise<Response>(resolve => answers.push(() => resolve(new Response(JSON.stringify(
      { delivered: false, outcome: "queued", consumeWhen: "next_turn", reason: "durable_accepted" })))));
  }));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(<Harness />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it("accepts a second message while the first is in flight and sends both in order", async () => {
  await sendTwice();

  expect(queued().map(item => item.status)).toEqual(["sending", "sending"]);
  expect(bodies).toHaveLength(1);
  await act(async () => answers[0]!());
  expect(bodies).toHaveLength(2);
  expect(bodies.map(body => body.delivery_id)).toEqual(queued().map(item => item.id));
  expect(new Set(bodies.map(body => body.delivery_id)).size).toBe(2);
  expect(bodies.every(body => body.ack_mode === "durable")).toBe(true);
  await act(async () => answers[1]!());
});

it("matches identical texts to their own echo by delivery id", async () => {
  await sendTwice();
  const [first, second] = queued();

  act(() => useDashboardStore.getState().processEvent({
    type: "intervention_sent", user: "dashboard", text: "same words", delivery_id: second!.id,
  } as unknown as SoulSSEEvent, 10));

  expect(queued().map(item => item.id)).toEqual([first!.id]);
});

it("fails only the delivery named by the server and offers retry, restore and dismiss", async () => {
  await sendTwice();
  await act(async () => answers[0]!());
  await act(async () => answers[1]!());
  const [first, second] = queued();

  act(() => failChatDelivery("session", first!.id, "node_unavailable"));

  expect(queued().map(item => item.status)).toEqual(["failed", "sending"]);
  const onRetry = vi.fn(), onRestore = vi.fn(), onDismiss = vi.fn();
  const bubble = document.body.appendChild(document.createElement("div"));
  const bubbleRoot = createRoot(bubble);
  act(() => bubbleRoot.render(
    <PendingMessageBubble sessionId="session" pending={queued()[0]!} onRetry={onRetry} onRestore={onRestore} onDismiss={onDismiss} />,
  ));
  const buttons = [...bubble.querySelectorAll("button")];
  expect(buttons).toHaveLength(3);
  act(() => buttons.forEach(button => button.click()));
  expect([onRetry, onRestore, onDismiss].map(handler => handler.mock.calls.length)).toEqual([1, 1, 1]);
  act(() => bubbleRoot.unmount());
  bubble.remove();

  await act(async () => { void api.retry("session", queued()[0]!); });
  expect(bodies.at(-1)!.delivery_id).not.toBe(first!.id);
  expect(queued().map(item => item.id)).toContain(second!.id);
  await act(async () => answers.at(-1)!());
});
