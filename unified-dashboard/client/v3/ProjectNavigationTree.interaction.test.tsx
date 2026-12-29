/**
 * @vitest-environment happy-dom
 */

import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFolderDragSurface, useFolderRootDropSurface } from "@seosoyoung/soul-ui";
import { ProjectNavigationTree } from "./ProjectNavigationTree";
import { createDomView } from "../tests/dom_test_helpers";

vi.mock("@seosoyoung/soul-ui", { spy: true });

describe("ProjectNavigationTree", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    ({ container, root } = createDomView());
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    document.body.replaceChildren();
    localStorage.clear();
  });

  it("starts collapsed and restores the shared v1 expansion key", () => {
    render();
    expect(container.textContent).not.toContain("Child");
    expect(container.querySelectorAll(".v3-project-tree-icon")).toHaveLength(1);

    button("Root 펼치기").click();
    expect(container.textContent).toContain("Child");
    expect(localStorage.getItem("soulstream:folder-tree:expanded:v1:root")).toBe("true");

    flushSync(() => root.unmount());
    container.replaceChildren();
    root = createRoot(container);
    render();
    expect(container.textContent).toContain("Child");
    expect(container.querySelectorAll(".v3-project-tree-icon")).toHaveLength(2);
  });

  it("uses actual folder parents for reorder and root drop", () => {
    render(true);

    expect(container.textContent).toContain("Home");
    expect(useFolderRootDropSurface).toHaveBeenLastCalledWith(["root", "other"]);
    expect(useFolderDragSurface).toHaveBeenCalledWith(expect.objectContaining({
      id: "root",
      data: expect.objectContaining({ parentFolderId: null, siblingIds: ["root", "other"] }),
    }));
    expect(useFolderDragSurface).toHaveBeenCalledWith(expect.objectContaining({
      id: "home",
      data: expect.objectContaining({ parentFolderId: "people", siblingIds: ["home"] }),
    }));
  });

  function render(includeHome = false) {
    flushSync(() => root.render(
      <ProjectNavigationTree
        folders={[
          { status: "open" as const, version: 1, archived: false, id: "root", name: "Root", sortOrder: 0, parentFolderId: null },
          { status: "open" as const, version: 1, archived: false, id: "child", name: "Child", sortOrder: 0, parentFolderId: "root" },
          ...(includeHome ? [
            { status: "open" as const, version: 1, archived: false, id: "other", name: "Other", sortOrder: 1, parentFolderId: null },
            { status: "open" as const, version: 1, archived: false, id: "home", name: "Home", sortOrder: 2, parentFolderId: "people" },
          ] : []),
        ]}
        selectedFolderId={null}
        isExpanded={(folderId) => localStorage.getItem(`soulstream:folder-tree:expanded:v1:${folderId}`) === "true"}
        onToggleExpanded={(folderId) => {
          const key = `soulstream:folder-tree:expanded:v1:${folderId}`;
          localStorage.setItem(key, String(localStorage.getItem(key) !== "true"));
          render();
        }}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
        onReorder={vi.fn(async () => undefined)}
      />,
    ));
  }

  function button(label: string): HTMLButtonElement {
    const target = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!target) throw new Error(`${label} 버튼을 찾지 못했습니다.`);
    return target;
  }
});
