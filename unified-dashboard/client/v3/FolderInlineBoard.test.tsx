/**
 * @vitest-environment happy-dom
 */

import { createElement, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageApiClient } from "@seosoyoung/soul-ui/page";
import { useDashboardStore } from "@seosoyoung/soul-ui";

import { FolderInlineBoard } from "./FolderInlineBoard";
import { discardFolderBoardItems } from "./folder-inline-board-api";
import type { FolderMoveTarget } from "./folder-move-targets";
import { clickSync, createDomView, jsonResponse, typeIntoSync } from "../tests/dom_test_helpers";

const documentItem = {
  id: "markdown:doc-1",
  folderId: "task-1",
  itemType: "markdown" as const,
  itemId: "doc-1",
  x: 20,
  y: 30,
  metadata: { title: "실수로 만든 문서", version: 1 },
};

describe("FolderInlineBoard document context menu", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let originalFetch: typeof globalThis.fetch;
  let originalMatchMedia: typeof window.matchMedia;

  beforeEach(() => {
    // 폴더별 공유 읽기는 모듈 전역이므로 테스트마다 갈아 끼우는 fetch와 섞이지 않게 비운다.
    discardFolderBoardItems("task-1");
    originalFetch = globalThis.fetch;
    originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    useDashboardStore.getState().reset();
    useDashboardStore.getState().setCatalog({ folders: [], sessions: {}, sessionList: [], boardItems: [documentItem] });
  });

  afterEach(() => {
    if (root) flushSync(() => root?.unmount());
    container?.remove();
    document.body.querySelectorAll("[data-base-ui-portal]").forEach((node) => node.remove());
    globalThis.fetch = originalFetch;
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
  });

  function mountBoard(props: Partial<ComponentProps<typeof FolderInlineBoard>> = {}) {
    const view = createDomView();
    ({ container, root } = view);
    const render = (next: Partial<ComponentProps<typeof FolderInlineBoard>> = {}) => view.renderSync(createElement(FolderInlineBoard, {
      folderId: "task-1",
      api: {} as PageApiClient,
      folderMoveTargets: [],
      onMarkdownDocumentsChanged: vi.fn(),
      ...props,
      ...next,
    }));
    render();
    return { container: view.container, render };
  }

  function stubFetch(handler: (url: string, init: RequestInit | undefined) => Response | undefined, boardItems: unknown[] = [documentItem]) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/board-items?")) return jsonResponse({ boardItems });
      const response = handler(url, init);
      if (response) return response;
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    return fetchMock;
  }

  function renderBoardItems(count: number) {
    const boardItems = Array.from({ length: count }, (_, index) => ({
      ...documentItem,
      id: `markdown:doc-${index + 1}`,
      itemId: `doc-${index + 1}`,
      metadata: { title: `보드 문서 ${index + 1}`, version: 1 },
    }));
    stubFetch(() => undefined, boardItems);
    useDashboardStore.getState().setCatalog({ folders: [], sessions: {}, sessionList: [], boardItems });
    mountBoard();
  }

  async function pollUntil(done: () => boolean, attempts: number) {
    for (let attempt = 0; attempt < attempts && !done(); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      flushSync(() => undefined);
    }
  }

  const query = <T extends HTMLElement = HTMLButtonElement>(selector: string) => container!.querySelector<T>(selector);

  function chooseFromContextMenu(row: HTMLElement, clientX: number, clientY: number, label: string) {
    flushSync(() => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY })));
    const action = Array.from(document.body.querySelectorAll<HTMLElement>("[role='menuitem']"))
      .find((item) => item.textContent?.trim() === label);
    expect(action).not.toBeUndefined();
    clickSync(action!);
  }

  it("omits move and delete for an editor without manage access", async () => {
    stubFetch(() => undefined);
    useDashboardStore.getState().setCatalog({
      folders: [], sessions: {}, boardItems: [documentItem], folderLevels: { "task-1": "edit" },
    });
    mountBoard();
    await vi.waitFor(() => expect(query(".v3-inline-board-row")).toBeTruthy());
    flushSync(() => query<HTMLElement>(".v3-inline-board-row")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 30 }),
    ));
    const labels = [...document.body.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim());
    expect(labels).toHaveLength(2);
    expect(labels).not.toContain("다른 폴더로 이동");
    expect(labels).not.toContain("문서 삭제");
  });

  it("shows the first five items and toggles the whole board", async () => {
    renderBoardItems(7);
    await vi.waitFor(() => expect(container!.textContent).toContain("7개"));
    const titles = () => Array.from(container!.querySelectorAll(".v3-inline-board-label"))
      .map((node) => node.textContent);
    const firstFive = Array.from({ length: 5 }, (_, index) => `📄 보드 문서 ${index + 1}`);
    expect(titles()).toEqual(firstFive);
    const expand = container!.querySelector<HTMLButtonElement>('[aria-label="보드 전체 펼치기"]');
    expect(expand?.getAttribute("aria-expanded")).toBe("false");
    flushSync(() => expand!.click());
    expect(titles()).toEqual(Array.from({ length: 7 }, (_, index) => `📄 보드 문서 ${index + 1}`));
    expect(container!.textContent).toContain("7개");
    const collapse = container!.querySelector<HTMLButtonElement>('[aria-label="보드 접기"]');
    expect(collapse?.getAttribute("aria-expanded")).toBe("true");
    flushSync(() => collapse!.click());
    expect(titles()).toEqual(firstFive);
    expect(container!.textContent).toContain("7개");
  });

  it.each([0, 4, 5])("does not show a whole-board toggle for %i items", async (count) => {
    renderBoardItems(count);
    await vi.waitFor(() => expect(container!.textContent).toContain(`${count}개`));
    expect(container!.querySelectorAll(".v3-inline-board-item")).toHaveLength(count);
    expect(container!.querySelector('[aria-label="보드 전체 펼치기"], [aria-label="보드 접기"]')).toBeNull();
  });

  it("moves the same board item to another task and removes the source row only after success", async () => {
    useDashboardStore.getState().setCatalog({
      folders: [{
        status: "open" as const,
        version: 1,
        archived: false,
        id: "task-2",
        name: "옮길 폴더",
        parentFolderId: null,
        projectPageId: "page-2",
        sortOrder: 0,
      }, {
        status: "open", version: 1, archived: false, id: "task-view", name: "읽기 전용",
        parentFolderId: null, projectPageId: "page-view", sortOrder: 1,
      }],
      sessions: {},
      sessionList: [],
      folderLevels: { "task-1": "manage", "task-2": "edit", "task-view": "view" },
      boardItems: [documentItem],
    });
    const fetchMock = stubFetch((url, init) => {
      if (url === "/api/planner/starred-folders" && (init?.method ?? "GET") === "GET") return jsonResponse({ items: [], nextCursor: null });
      if (url === "/api/access/move-preview" && init?.method === "POST") {
        return jsonResponse({ people: [{ userId: "user-1", name: "Jamie", level: "view" }] });
      }
      if (url === "/api/board-items/markdown%3Adoc-1/folder" && init?.method === "PATCH") {
        return jsonResponse({ ok: true, boardItem: { ...documentItem, folderId: "task-2" } });
      }
      return undefined;
    });
    const target = {
      folderId: "task-2",
      page: { id: "page-2", title: "옮길 폴더" },
    } as FolderMoveTarget;
    const { container } = mountBoard({ folderMoveTargets: [target] });
    await pollUntil(() => Boolean(container.querySelector(".v3-inline-board-row")), 5);

    const row = container.querySelector<HTMLElement>(".v3-inline-board-row");
    expect(row?.textContent).toContain("실수로 만든 문서");
    chooseFromContextMenu(row!, 100, 80, "다른 폴더로 이동");
    const targets = document.body.querySelector<HTMLElement>('[data-testid="v3-run-move-targets"]');
    expect(targets).not.toBeNull();
    const findTab = (name: string) => Array.from(targets!.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((button) => button.textContent?.trim() === name);
    await vi.waitFor(() => expect(findTab("전체")).not.toBeUndefined());
    expect(findTab("전체")?.getAttribute("aria-selected")).toBe("true");
    const findTargetAction = () => targets!.querySelector<HTMLButtonElement>('button[aria-label="옮길 폴더"]');
    await vi.waitFor(() => expect(findTargetAction()).not.toBeUndefined());
    const targetAction = findTargetAction();
    const findConfirmAction = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "이동");
    expect(targetAction?.disabled).toBe(false);
    expect(targets!.querySelector<HTMLButtonElement>('button[aria-label="읽기 전용"]')?.disabled).toBe(true);
    expect(findConfirmAction()).not.toBeUndefined();
    clickSync(targetAction!);
    await vi.waitFor(() => expect(findConfirmAction()?.disabled).toBe(false));
    expect(container.querySelector(".v3-inline-board-row")).not.toBeNull();
    expect(fetchMock.mock.calls.some(([input, init]) => (
      String(input).endsWith("/folder") && init?.method === "PATCH"
    ))).toBe(false);
    const confirmAction = findConfirmAction();
    flushSync(() => confirmAction!.click());
    await vi.waitFor(() => expect(document.body.querySelector("[role=status]")?.textContent).toContain("Jamie (view)"));
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith("/folder") && init?.method === "PATCH")).toBe(false);
    const moveAnyway = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent?.trim() === "그래도 이동");
    expect(moveAnyway).toBeDefined();
    clickSync(moveAnyway!);
    await pollUntil(() => !container.querySelector(".v3-inline-board-row"), 5);

    const patchCall = fetchMock.mock.calls.find(([input, init]) => (
      String(input).endsWith("/folder") && init?.method === "PATCH"
    ));
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
      confirmAccessLoss: true,
      folderId: "task-2",
    });
    expect(container.querySelector(".v3-inline-board-row")).toBeNull();
    expect(useDashboardStore.getState().catalog?.boardItems?.find((item) => item.id === documentItem.id))
      .toMatchObject({ itemId: "doc-1", folderId: "task-2" });
  });

  it("re-fetches inline markdown when the task document revision changes", async () => {
    let storedDocument = {
      id: "doc-1",
      title: "실수로 만든 문서",
      body: "오버레이 저장 전 본문",
      version: 1,
    };
    stubFetch((url) => url.endsWith("/api/markdown-documents/doc-1") ? jsonResponse(storedDocument) : undefined);
    const { container: boardContainer, render } = mountBoard({ markdownDocumentsRevision: 0 });
    await pollUntil(() => Boolean(boardContainer.querySelector(".v3-inline-board-row")), 10);
    const expand = boardContainer.querySelector<HTMLButtonElement>(
      '[aria-label="실수로 만든 문서 펼치기"]',
    );
    expect(expand).not.toBeNull();
    flushSync(() => expand!.click());
    await vi.waitFor(() => expect(boardContainer.querySelector(".v3-inline-markdown")?.textContent)
      .toContain("오버레이 저장 전 본문"));

    storedDocument = { ...storedDocument, body: "오버레이 저장 후 본문", version: 2 };
    render({ markdownDocumentsRevision: 1 });
    await vi.waitFor(() => expect(boardContainer.querySelector(".v3-inline-markdown")?.textContent)
      .toContain("오버레이 저장 후 본문"));
  });

  it("creates markdown through REST without board coordinates and starts renaming", async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === "/api/markdown-documents" && init?.method === "POST") {
        return jsonResponse({
          document: { id: "doc-new", title: "제목 없는 문서", body: "", version: 1 },
          boardItem: {
            ...documentItem,
            id: "markdown:doc-new",
            itemId: "doc-new",
            metadata: { title: "제목 없는 문서", version: 1 },
          },
        }, 201);
      }
      return undefined;
    }, []);
    mountBoard();
    await vi.waitFor(() => expect(container!.textContent).toContain("0개"));

    flushSync(() => query('[aria-label="마크다운 추가"]')!.click());
    await vi.waitFor(() => expect(container!.querySelector('[aria-label="마크다운 이름"]')).not.toBeNull());

    const createCall = fetchMock.mock.calls.find(([input, init]) => (
      String(input) === "/api/markdown-documents" && init?.method === "POST"
    ));
    expect(JSON.parse(String(createCall?.[1]?.body))).toEqual({
      folderId: "task-1",
      title: "제목 없는 문서",
      body: "",
    });
    expect(useDashboardStore.getState().catalog?.boardItems?.some((item) => item.id === "markdown:doc-new"))
      .toBe(true);
  });

  it("keeps the board unchanged when markdown creation fails", async () => {
    stubFetch((url, init) => url === "/api/markdown-documents" && init?.method === "POST"
      ? jsonResponse({ error: "boom" }, 500)
      : undefined, []);
    mountBoard();
    await vi.waitFor(() => expect(container!.textContent).toContain("0개"));

    flushSync(() => query('[aria-label="마크다운 추가"]')!.click());
    await vi.waitFor(() => expect(container!.textContent).toContain("문서를 만들지 못했습니다."));
    expect(container!.querySelector('[aria-label="마크다운 이름"]')).toBeNull();
    expect(container!.querySelectorAll(".v3-inline-board-item")).toHaveLength(0);
  });

  it("renames markdown through REST with the expected version", async () => {
    const fetchMock = stubFetch((url) => url === "/api/markdown-documents/doc-1"
      ? jsonResponse({ id: "doc-1", title: "새 제목", body: "", version: 2 })
      : undefined);
    mountBoard();
    await vi.waitFor(() => expect(container!.textContent).toContain("실수로 만든 문서"));

    flushSync(() => query('[aria-label="실수로 만든 문서 이름 수정"]')!.click());
    const input = container!.querySelector<HTMLInputElement>('[aria-label="마크다운 이름"]');
    expect(input).not.toBeNull();
    typeIntoSync(input!, "새 제목");
    flushSync(() => query('[aria-label="마크다운 이름 변경 저장"]')!.click());
    await vi.waitFor(() => expect(container!.textContent).toContain("새 제목"));

    const putCall = fetchMock.mock.calls.find(([request, init]) => (
      String(request) === "/api/markdown-documents/doc-1" && init?.method === "PUT"
    ));
    expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({
      title: "새 제목",
      expectedVersion: 1,
    });
  });

  it("deletes markdown only after confirmation and keeps the row when deletion fails", async () => {
    let deleteAttempt = 0;
    const fetchMock = stubFetch((url, init) => {
      if (url === "/api/markdown-documents/doc-1" && init?.method === "DELETE") {
        deleteAttempt += 1;
        return deleteAttempt === 1 ? jsonResponse({ error: "boom" }, 500) : new Response(null, { status: 204 });
      }
      return undefined;
    });
    mountBoard();
    await vi.waitFor(() => expect(container!.textContent).toContain("실수로 만든 문서"));

    chooseFromContextMenu(query<HTMLElement>(".v3-inline-board-row")!, 40, 30, "문서 삭제");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    const confirm = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === "삭제");
    await vi.waitFor(() => expect(confirm()).not.toBeUndefined());
    flushSync(() => confirm()!.click());
    await vi.waitFor(() => expect(document.body.textContent).toContain("마크다운 문서를 삭제하지 못했습니다 (500)"));
    expect(container!.querySelector(".v3-inline-board-row")).not.toBeNull();

    flushSync(() => confirm()!.click());
    await vi.waitFor(() => expect(container!.querySelector(".v3-inline-board-row")).toBeNull());
    expect(deleteAttempt).toBe(2);
  });
});

