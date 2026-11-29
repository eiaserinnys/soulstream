import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@soulstream/i18n";

import {
  fetchInlineCustomView,
  fetchInlineMarkdown,
  fetchFolderBoardContainerItems,
  fetchFolderBoardItems,
  saveInlineMarkdown,
} from "./folder-inline-board-api";

describe("task inline board API", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads a task container once and excludes run sessions", async () => {
    const fetchMock = vi.fn(async () => json({
      boardItems: [
        boardItem("session", "run-1"),
        boardItem("markdown", "doc-1"),
        boardItem("custom_view", "view-1"),
        boardItem("asset", "asset-1"),
      ],
    }));

    await expect(fetchFolderBoardItems("rb-a", fetchMock as typeof globalThis.fetch))
      .resolves.toMatchObject([
        { itemType: "markdown", itemId: "doc-1" },
        { itemType: "custom_view", itemId: "view-1" },
        { itemType: "asset", itemId: "asset-1" },
      ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/board-items?folderId=rb-a",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("keeps every board item for the full task board", async () => {
    const fetchMock = vi.fn(async () => json({
      boardItems: [
        boardItem("session", "run-1"),
        boardItem("markdown", "doc-1"),
        boardItem("custom_view", "view-1"),
      ],
    }));

    await expect(fetchFolderBoardContainerItems("rb-a", fetchMock as typeof globalThis.fetch))
      .resolves.toMatchObject([
        { itemType: "session", itemId: "run-1" },
        { itemType: "markdown", itemId: "doc-1" },
        { itemType: "custom_view", itemId: "view-1" },
      ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a projected board loading through a transient 404, then accepts an empty board", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(json({ boardItems: [] }));

    const pending = fetchFolderBoardContainerItems("rb-new", fetchMock as typeof globalThis.fetch);
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports a missing board only after the bounded projection retries are exhausted", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    const pending = fetchFolderBoardContainerItems("rb-missing", fetchMock as typeof globalThis.fetch);
    const rejection = expect(pending).rejects.toThrow("보드 항목을 불러오지 못했습니다 (404)");

    await vi.runAllTimersAsync();

    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("aborts the board projection retry when its surface unmounts", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    const pending = fetchFolderBoardContainerItems(
      "rb-aborted",
      fetchMock as typeof globalThis.fetch,
      controller.signal,
    );
    await vi.advanceTimersByTimeAsync(0);

    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("loads markdown and custom view documents only through their existing routes", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ id: "doc-1", title: "결정", body: "# 본문", version: 2 }))
      .mockResolvedValueOnce(json({ id: "view-1", title: "진행률", html: "<b>42%</b>", revision: 3 }));

    await expect(fetchInlineMarkdown("doc-1", (key) => key, fetchMock as typeof globalThis.fetch))
      .resolves.toMatchObject({ body: "# 본문" });
    await expect(fetchInlineCustomView("view-1", fetchMock as typeof globalThis.fetch))
      .resolves.toMatchObject({ html: "<b>42%</b>" });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/markdown-documents/doc-1",
      "/api/custom-views/view-1",
    ]);
  });

  it("saves inline markdown through the existing v1 PUT contract", async () => {
    const fetchMock = vi.fn(async () => json({
      id: "doc-1",
      title: "결정",
      body: "# 수정 본문",
      version: 3,
    }));

    await expect(saveInlineMarkdown({
      documentId: "doc-1",
      title: "결정",
      body: "# 수정 본문",
      expectedVersion: 2,
    }, createI18n("ko").t, fetchMock as typeof globalThis.fetch)).resolves.toMatchObject({ version: 3 });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/markdown-documents/doc-1",
      expect.objectContaining({
        method: "PUT",
        credentials: "same-origin",
        body: JSON.stringify({ title: "결정", body: "# 수정 본문", expectedVersion: 2 }),
      }),
    );
  });

  it("rejects a stale inline markdown save so the shared editor keeps its draft", async () => {
    const fetchMock = vi.fn(async () => new Response("conflict", { status: 409 }));

    await expect(saveInlineMarkdown({
      documentId: "doc-1",
      title: "결정",
      body: "# 수정 본문",
      expectedVersion: 2,
    }, createI18n("ko").t, fetchMock as typeof globalThis.fetch)).rejects.toThrow("다른 곳에서 변경");
  });
});

function boardItem(itemType: string, itemId: string) {
  return {
    id: `${itemType}:${itemId}`,
    folderId: "folder-a",
    itemType,
    itemId,
    x: 0,
    y: 0,
    metadata: { title: itemId },
  };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
