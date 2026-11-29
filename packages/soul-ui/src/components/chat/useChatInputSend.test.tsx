/**
 * @vitest-environment jsdom
 */

import { act, useState } from "react";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { submitIntervention, SubmitInterventionHttpError } from "./submitIntervention";
import { createChatSessionStore, useDashboardStore } from "../../stores/dashboard-store";
import { reportMessageContext } from "../../shared/persistent-report";
import type { PersistentReportEntry } from "@soulstream/wire-schema/persistent-report";
import type { PendingChatSend } from "../../stores/dashboard-store-types";
import {
  useChatInputSend,
  type UseChatInputSendArgs,
  type UseChatInputSendResult,
} from "./useChatInputSend";

vi.mock("./submitIntervention", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./submitIntervention")>()),
  submitIntervention: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

type PendingSend = PendingChatSend;

type PendingSendActions = {
  getPendingChatSend: (sessionId: string) => PendingSend | undefined;
  setPendingChatSend: (sessionId: string, send: PendingSend | null) => void;
};

type ExtendedResult = UseChatInputSendResult & {
  retry: (sessionId: string, pending: PendingSend) => Promise<void>;
};

let latest: ExtendedResult | null = null;
let textareaValue: string | null = null;
let pendingReason: string | null = null;
let inputDisabled = true;
let sendDisabled = false;
let sendStatus = "";

function Harness({
  args,
  actions,
  onSendFailure,
}: {
  args: UseChatInputSendArgs;
  actions: PendingSendActions;
  onSendFailure: () => void;
}) {
  const [text, setText] = useState("draft to send");
  const pending = useDashboardStore((state) => (
    args.activeSessionKey ? state.pendingChatSends[args.activeSessionKey] : undefined
  ));
  latest = useChatInputSend({
    ...args,
    getPendingChatSend: actions.getPendingChatSend,
    setPendingChatSend: actions.setPendingChatSend,
    onBeforeSend: (messageText) => {
      args.onBeforeSend?.(messageText);
      setText("");
    },
    onSendFailure,
  });
  textareaValue = text;
  pendingReason = pending?.reason ?? null;
  inputDisabled = false;
  sendDisabled = pending !== undefined;
  sendStatus = pending?.status === "sending" ? "보내는 중" : "";

  return (
    <>
      <textarea
        data-testid="composer"
        disabled={inputDisabled}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div data-testid="pending-status">{sendStatus}</div>
      <div data-testid="pending-reason">{pendingReason}</div>
      <button data-testid="send" disabled={sendDisabled} />
    </>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useChatInputSend pending message", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let onSendFailure: ReturnType<typeof vi.fn>;
  let actions: PendingSendActions;
  let args: UseChatInputSendArgs;

  beforeEach(() => {
    useDashboardStore.getState().reset();
    useDashboardStore.getState().setActiveSession("session-1");
    textareaValue = null;
    pendingReason = null;
    inputDisabled = true;
    sendDisabled = false;
    sendStatus = "";
    onSendFailure = vi.fn();
    actions = {
      getPendingChatSend: (sessionId) => useDashboardStore.getState().pendingChatSends[sessionId],
      setPendingChatSend: (sessionId, pending) =>
        useDashboardStore.getState().setPendingChatSend(sessionId, pending),
    };
    args = {
      activeSessionKey: "session-1",
      isFinished: false,
      fileUploadUrl: "/api/attachments/sessions",
      uploadedPaths: ["/tmp/evidence.png"],
      uploadedAttachments: [{
        id: "upload-1",
        file: new File(["evidence"], "evidence.png", { type: "image/png" }),
        path: "/tmp/evidence.png",
      }],
      getPendingChatSend: () => undefined,
      setPendingChatSend: () => {},
      clearDraft: vi.fn(),
      setActiveSession: vi.fn(),
      onBeforeSend: vi.fn(),
      onAfterSend: vi.fn(),
    };
    vi.mocked(submitIntervention).mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root !== null) act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    latest = null;
    vi.clearAllMocks();
  });

  function render() {
    act(() => root?.render(
      <Harness args={args} actions={actions} onSendFailure={onSendFailure} />,
    ));
  }

  it.each(['예산 확인: 응 대신 보류합니다', '다른 글\n\n예산 확인: 응', '예산 확인: 응\n추가 글'])('sends visible context rather than a reply for %s', async text => {
    const entry: PersistentReportEntry = { key: 'budget', kind: 'ask', title: '예산 확인', card_numbers: [], context: '', action: '', options: ['응'], state: 'open', answer: '', updated_at: 'first' };
    args.getMessageContext = value => reportMessageContext([entry], 'budget', { key: 'budget', option: '응', line: '예산 확인: 응' }, value);
    vi.mocked(submitIntervention).mockResolvedValue({ ok: true, delivered: true, reason: null, consumeWhen: null });
    render();
    await act(async () => latest!.send(text));
    expect(vi.mocked(submitIntervention).mock.calls[0][0].contextItems).toEqual([{ key: 'persistent_report_visible', content: { key: 'budget', title: '예산 확인' } }]);
    expect(useDashboardStore.getState().pendingChatSends['session-1']?.persistentReportSource).toBeUndefined();
  });

  it.each(['reply', 'cancel'] as const)('acknowledges the retained report %s marker through the ordinary chat retry', async kind => {
    const contextItems = [{ key: kind === 'reply' ? 'persistent_report_reply' : 'persistent_report_visible', content: { key: 'report-a', option: '응' } }];
    const failed: PendingChatSend = { id: 'report-retry', status: 'failed', text: '확인: 응', messageText: '확인: 응', attachmentPaths: [], attachments: [], mode: 'intervention', contextItems,
      persistentReportOperation: { key: 'report-a', updatedAt: 'first', kind } };
    useDashboardStore.getState().setPendingChatSend('session-1', failed);
    vi.mocked(submitIntervention).mockResolvedValue({ ok: true, delivered: true, reason: null, consumeWhen: null });
    render();
    await act(async () => latest!.retry('session-1', failed));
    expect(useDashboardStore.getState().pendingChatSends['session-1']).toMatchObject({ id: failed.id, persistentReportOperation: { ...failed.persistentReportOperation, acknowledged: true } });
    expect(vi.mocked(submitIntervention).mock.calls[0][0]).toMatchObject({ contextItems });
  });

  it.each([false, true])('captures report context and preserves it through retry (resume=%s)', async isFinished => {
    args.isFinished = isFinished;
    const contextItems = [{ key: 'persistent_report_reply', content: { key: 'report-a', option: '응' } }];
    args.getMessageContext = vi.fn().mockReturnValue({ contextItems });
    vi.mocked(submitIntervention).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ok: true, delivered: true, reason: null, consumeWhen: null });
    render();
    await act(async () => { await latest!.send('확인: 응'); });
    const pending = useDashboardStore.getState().pendingChatSends['session-1'];
    expect(pending.contextItems).toEqual(contextItems);
    expect(pending.status).toBe('failed');
    args.getMessageContext = vi.fn().mockReturnValue({});
    render();
    await act(async () => { await latest!.retry('session-1', pending); });
    expect(vi.mocked(submitIntervention).mock.calls[1][0]).toMatchObject({ contextItems, attachmentPaths: ['/tmp/evidence.png'] });
    expect(args.getMessageContext).not.toHaveBeenCalled();
  });

  it("clears the composer immediately, keeps it editable, and shows a sending bubble", async () => {
    const request = deferred<{
      ok: true;
      delivered: boolean | null;
      reason: string | null;
      consumeWhen: null;
    }>();
    vi.mocked(submitIntervention).mockReturnValue(request.promise);
    render();

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = latest!.send("  keep this draft  ");
    });

    expect(textareaValue).toBe("");
    expect(useDashboardStore.getState().pendingChatSends["session-1"]?.status).toBe("sending");
    expect(sendStatus).toBe("보내는 중");
    expect(inputDisabled).toBe(false);
    expect(sendDisabled).toBe(true);
    expect(args.onBeforeSend).toHaveBeenCalledWith(
      "keep this draft\n\n[첨부 파일 로컬 경로: /tmp/evidence.png]",
    );

    await act(async () => {
      request.resolve({ ok: true, delivered: true, reason: null, consumeWhen: null });
      await sendPromise;
    });

    expect(useDashboardStore.getState().pendingChatSends["session-1"]?.status).toBe("sending");
    expect(args.onAfterSend).toHaveBeenCalledOnce();
  });

  it("sends ready attachment paths when the message body is empty", async () => {
    vi.mocked(submitIntervention).mockResolvedValue({ ok: true, delivered: true, reason: null, consumeWhen: null });
    render();

    await act(async () => {
      await latest!.send("  ");
    });

    expect(submitIntervention).toHaveBeenCalledOnce();
    expect(vi.mocked(submitIntervention).mock.calls[0]?.[0]).toMatchObject({
      sessionKey: "session-1",
      text: "[첨부 파일 로컬 경로: /tmp/evidence.png]",
      attachmentPaths: ["/tmp/evidence.png"],
    });
    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toMatchObject({
      text: "",
      messageText: "[첨부 파일 로컬 경로: /tmp/evidence.png]",
      attachmentPaths: ["/tmp/evidence.png"],
    });
    expect(args.onBeforeSend).toHaveBeenCalledWith("[첨부 파일 로컬 경로: /tmp/evidence.png]");
  });

  it("does not send an empty message when no ready attachment path exists", async () => {
    args.uploadedPaths = [];
    args.uploadedAttachments = [];
    vi.mocked(submitIntervention).mockResolvedValue({ ok: true, delivered: true, reason: null, consumeWhen: null });
    render();

    await act(async () => {
      await latest!.send(" \n ");
    });

    expect(submitIntervention).not.toHaveBeenCalled();
    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toBeUndefined();
  });

  it("keeps failed text in a failed bubble and does not restore it into the composer", async () => {
    vi.mocked(submitIntervention).mockRejectedValue(new TypeError("fetch failed"));
    render();

    await act(async () => {
      await latest!.send("draft to send");
    });

    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toMatchObject({
      status: "failed",
      reason: "전달을 확인하지 못했습니다",
    });
    expect(textareaValue).toBe("");
    expect(pendingReason).toBe("전달을 확인하지 못했습니다");
    expect(onSendFailure).toHaveBeenCalledOnce();
    expect(latest?.error).toBeNull();
  });

  it("uses the existing server error message only when an HTTP status is available", async () => {
    vi.mocked(submitIntervention).mockRejectedValue(
      new SubmitInterventionHttpError("세션을 찾을 수 없습니다", 404),
    );
    render();

    await act(async () => {
      await latest!.send("draft to send");
    });

    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toMatchObject({
      status: "failed",
      reason: "전송하지 못했습니다: 세션을 찾을 수 없습니다",
    });
    expect(textareaValue).toBe("");
  });

  it.each([null, "HTTP 503"])("uses the HTTP detail field in Japanese: %s", async (detail) => {
    const i18n = createI18n("ja");
    vi.mocked(submitIntervention).mockRejectedValue(new SubmitInterventionHttpError(detail, 503, "ja"));
    await act(async () => root?.render(
      <I18nextProvider i18n={i18n}><Harness args={args} actions={actions} onSendFailure={onSendFailure} /></I18nextProvider>,
    ));
    await act(async () => { await latest!.send("draft to send"); });
    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toMatchObject({
      status: "failed",
      reason: i18n.t("ui.chat.sendFailed", { detail: detail ?? i18n.t("ui.chat.unknownError") }),
    });
  });

  it("ignores an HTTP failure after the server event already cleared the slot", async () => {
    const request = deferred<{
      ok: true;
      delivered: boolean | null;
      reason: string | null;
      consumeWhen: null;
    }>();
    vi.mocked(submitIntervention).mockReturnValue(request.promise);
    render();

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = latest!.send("draft to send");
    });
    const started = useDashboardStore.getState().pendingChatSends["session-1"]!;
    act(() => useDashboardStore.getState().processEvent({
      type: "user_message",
      user: "dashboard",
      text: started.messageText,
      timestamp: 1_790_000_010,
    } as unknown as import("../../shared/types").SoulSSEEvent, 10));

    await act(async () => {
      request.reject(new TypeError("network disconnected"));
      await sendPromise;
    });

    expect(started.status).toBe("sending");
    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toBeUndefined();
    expect(textareaValue).toBe("");
    expect(latest?.error).toBeNull();
  });

  it("retries the same message and attachment paths through the same session route", async () => {
    vi.mocked(submitIntervention)
      .mockResolvedValueOnce({ ok: true, delivered: null, reason: "verdict_unknown", consumeWhen: null })
      .mockResolvedValueOnce({ ok: true, delivered: true, reason: null, consumeWhen: null });
    render();

    await act(async () => {
      await latest!.send("draft to send");
    });
    const failed = useDashboardStore.getState().pendingChatSends["session-1"]!;
    expect(failed.status).toBe("failed");

    await act(async () => {
      await latest!.retry("session-1", failed);
    });

    expect(submitIntervention).toHaveBeenCalledTimes(2);
    expect(vi.mocked(submitIntervention).mock.calls[1]?.[0]).toMatchObject({
      sessionKey: "session-1",
      text: "draft to send\n\n[첨부 파일 로컬 경로: /tmp/evidence.png]",
      attachmentPaths: ["/tmp/evidence.png"],
    });
    expect(useDashboardStore.getState().pendingChatSends["session-1"]?.status).toBe("sending");
  });

  it("sends a scoped transcript message to its own session while PAS stays active globally", async () => {
    const overlay = createChatSessionStore("assigned-session");
    useDashboardStore.getState().setActiveSession("pas-session");
    args.activeSessionKey = overlay.store.getState().activeSessionKey;
    vi.mocked(submitIntervention).mockResolvedValue({
      ok: true,
      delivered: true,
      reason: null,
      consumeWhen: null,
    });
    render();

    await act(async () => {
      await latest!.send("assigned message");
    });

    expect(vi.mocked(submitIntervention).mock.calls[0]?.[0]).toMatchObject({
      sessionKey: "assigned-session",
      text: "assigned message\n\n[첨부 파일 로컬 경로: /tmp/evidence.png]",
    });
    expect(useDashboardStore.getState().activeSessionKey).toBe("pas-session");
    expect(useDashboardStore.getState().pendingChatSends["assigned-session"]?.status).toBe("sending");
    expect(useDashboardStore.getState().pendingChatSends["pas-session"]).toBeUndefined();
  });

  it("clears the message slot when the server accepts a card question answer without a chat echo", async () => {
    vi.mocked(submitIntervention).mockResolvedValue({
      ok: true,
      delivered: true,
      reason: "card_question_answered",
      consumeWhen: null,
    });
    render();

    await act(async () => {
      await latest!.send("draft to send");
    });

    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toBeUndefined();
    expect(args.onAfterSend).toHaveBeenCalledOnce();
  });

  it("clears the retried slot when a retried card question answer is accepted", async () => {
    const failed: PendingChatSend = {
      id: "report-retry-431",
      status: "failed",
      reason: "전달을 확인하지 못했습니다",
      text: "확인: 응",
      messageText: "확인: 응",
      attachmentPaths: [],
      attachments: [],
      mode: "intervention",
      contextItems: [{ key: "persistent_report_reply", content: { key: "report-a", option: "응" } }],
      persistentReportOperation: { key: "report-a", updatedAt: "first", kind: "reply" },
    };
    useDashboardStore.getState().setPendingChatSend("session-1", failed);
    vi.mocked(submitIntervention).mockResolvedValue({
      ok: true,
      delivered: true,
      reason: "card_question_answered",
      consumeWhen: null,
    });
    render();

    await act(async () => {
      await latest!.retry("session-1", failed);
    });

    expect(useDashboardStore.getState().pendingChatSends["session-1"]).toBeUndefined();
  });
});
