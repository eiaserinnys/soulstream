/** @vitest-environment happy-dom */

import { flushSync } from "react-dom";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { renameFolderOptimistic } from "../lib/folder-operations";
import { createDomView } from "../tests/dom_test_helpers";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { FolderTitleEditor } from "./FolderTitleEditor";

describe("FolderTitleEditor", () => {
  it("exposes the task title as a click-to-edit control", () => {
    const html = renderToStaticMarkup(
      <FolderTitleEditor title="폴더 제목" onRename={vi.fn()} />,
    );

    expect(html).toContain("폴더 제목");
    expect(html).toContain('aria-label="폴더 제목 편집"');
    expect(html).toContain('title="클릭해서 폴더 제목 편집"');
  });
});

it.each([
  [403, "이 작업을 할 권한이 없습니다."],
  [409, "폴더가 변경되었습니다. 현재 상태를 확인하고 다시 시도하세요."],
])("shows the translated HTTP %s refusal in the inline title editor", async (status, detail) => {
  const { container, root } = createDomView();
  const previousCatalog = useDashboardStore.getState().catalog;
  const folder = {
    id: "project", name: "Before", version: 1, sortOrder: 0,
    archived: false, status: "open" as const, parentFolderId: null,
  };
  useDashboardStore.setState({ catalog: { folders: [folder], sessions: {} } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status })));

  try {
    flushSync(() => root.render(
      <FolderTitleEditor title={folder.name} onRename={title => renameFolderOptimistic(folder.id, title)} />,
    ));
    flushSync(() => container.querySelector("button")!.click());
    const input = container.querySelector("input")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    flushSync(() => {
      setValue.call(input, "After");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe(`폴더 제목 변경 실패 · ${detail}`));
    expect(input.value).toBe("After");
    expect(useDashboardStore.getState().catalog?.folders).toEqual([folder]);
  } finally {
    flushSync(() => root.unmount());
    container.remove();
    useDashboardStore.setState({ catalog: previousCatalog });
    vi.unstubAllGlobals();
  }
});
