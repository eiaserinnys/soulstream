/**
 * @vitest-environment happy-dom
 */

import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vitest";

import { MobileProjectList } from "./MobileProjectList";
import { createDomView } from "../tests/dom_test_helpers";

describe("MobileProjectList", () => {
  it("shows the recursive project order and enters through the selected folder", () => {
    const { container, root } = createDomView();
    const onSelect = vi.fn();
    const folders = [
      folder("child", "대시보드", "root"),
      folder("ops", "운영", null),
      folder("root", "가상 프로젝트", null),
    ];

    flushSync(() => root.render(<MobileProjectList folders={folders} onSelect={onSelect} />));
    const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "📂가상 프로젝트",
      "↳대시보드",
      "📂운영",
    ]);
    expect(buttons[1]?.style.getPropertyValue("--v3-mobile-project-depth")).toBe("1");

    buttons[1]?.click();
    expect(onSelect).toHaveBeenCalledWith(folders[0]);

    flushSync(() => root.unmount());
    container.remove();
  });
});

function folder(id: string, name: string, parentFolderId: string | null) {
  return { status: "open" as const, version: 1, archived: false,  id, name, parentFolderId, sortOrder: 0, projectPageId: `project-${id}` };
}
