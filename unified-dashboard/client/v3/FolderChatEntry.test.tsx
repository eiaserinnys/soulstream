/** @vitest-environment happy-dom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { FolderDetailPane } from "./FolderDetailPane";
import { SessionMenuProvider } from "./SessionMenuProvider";

vi.mock("@seosoyoung/soul-ui", async importOriginal => ({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ user: null, isLoading: false, isAuthenticated: false }),
}));
vi.mock("./FolderInlineBoard", () => ({ FolderInlineBoard: () => null }));
vi.mock("./FolderCardSection", () => ({ FolderCardSection: () => null }));
vi.mock("./prepare-session-menu-succession", () => ({
  prepareSessionMenuSuccession: async (session: SessionSummary) => ({
    currentSession: session,
    folderTitle: "폴더",
    folderPageId: "page-1",
    folderId: "folder-1",
    contextItems: [],
    documentOptions: [],
    predecessorOptions: [{ sessionId: session.agentSessionId, label: session.displayName, runNumber: null }],
    pageDefaults: null,
  }),
}));

describe("folder chat entry points", () => {
  const previous: SessionSummary = {
    agentSessionId: "previous", displayName: "Earlier chat", status: "completed",
    eventCount: 0, folderId: "folder-1", nodeId: "node-1", agentId: "agent-1",
  };
  const noOp = () => {};
  const asyncNoOp = async () => {};
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let client: QueryClient;

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: noOp, removeEventListener: noOp }));
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    flushSync(() => root.render(
      <QueryClientProvider client={client}>
        <SessionMenuProvider sessions={[previous]} onRename={asyncNoOp} onDelete={asyncNoOp}
          onMove={asyncNoOp} onCreated={noOp}>
          <FolderDetailPane
            task={{
              page: { id: "page-1", title: "폴더", daily_date: null, version: 1, metadata: {},
                archived: false, created_at: "", updated_at: "" },
              folderId: "folder-1", blocks: [], status: "open", parentFolderId: null,
              sessionIds: [previous.agentSessionId], stateVector: "", assignee: "", contextCount: 0, progress: null,
            }}
            folderSections={null} parentFolder={null} onOpenParent={noOp} projectFolderId={null}
            folders={[]} contextInvalidationKey={0} sessions={[previous]}
            runSessionLoadStates={new Map([[previous.agentSessionId, "ready"]])}
            runHistoryTotal={1} runHistoryHasMore={false} runHistoryLoading={false} activeSessionId={null}
            markdownDocumentsRevision={0} focusRequest={null} onFocusRequestHandled={noOp}
            onLoadMoreRuns={asyncNoOp} sessionDefaults={null} onReturnToToday={noOp} folderMoveTargets={[]}
            onOpenSession={noOp} onRenameFolderTitle={asyncNoOp} onSaveDescription={asyncNoOp}
            onFolderBlocksChanged={noOp}
          />
        </SessionMenuProvider>
      </QueryClientProvider>,
    ));
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  });

  const previousSwitch = () => document.body.querySelector('[role="switch"][aria-label="이전 세션 이어받기"]');

  it("opens a fresh chat from the folder button and restores focus on cancellation", async () => {
    const button = host.querySelector<HTMLButtonElement>('header button[aria-label="새 세션"]')!;
    button.focus();
    flushSync(() => button.click());
    expect(previousSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(previousSwitch()?.hasAttribute("disabled")).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(document.body.querySelector('[aria-label="초기 지시"]')));

    const cancel = [...document.body.querySelectorAll("button")].find(element => element.textContent === "취소")!;
    flushSync(() => cancel.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("continues the selected chat by default when opened from its menu", async () => {
    const row = host.querySelector('[data-session-id="previous"]')!;
    flushSync(() => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const continueItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(element => element.textContent?.includes("이 세션을 이어서 시작하기"))!;
    flushSync(() => continueItem.click());
    await vi.waitFor(() => expect(previousSwitch()?.getAttribute("aria-checked")).toBe("true"));
    expect(document.body.querySelector('[aria-label="이어받을 이전 세션"]')?.textContent).toContain(previous.displayName);
  });
});
