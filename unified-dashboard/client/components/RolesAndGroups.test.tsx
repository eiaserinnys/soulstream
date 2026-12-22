/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it } from "vitest";
import { RolesAndGroups } from "./RolesAndGroups";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();

it("offers Deny for a folder and excludes it from All folders", async () => {
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(
      <RolesAndGroups
        catalog={{ roles: [], groups: [], assignments: [] }}
        folders={[{ id: "b", name: "Folder B" }]}
        users={[]}
        request={fetch}
        reload={async () => {}}
      />,
    ));
    const rootSelect = container.querySelector<HTMLButtonElement>(
      '[aria-label="모든 폴더와 폴더에 속하지 않은 세션"]',
    )!;
    const folderSelect = container.querySelector<HTMLButtonElement>('[aria-label="Folder B"]')!;
    const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    await act(async () => rootSelect.click());
    expect(options().length).toBe(6);
    expect(options().some((option) => option.textContent === "거부")).toBe(false);
    await act(async () => rootSelect.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true,
    })));
    await act(async () => folderSelect.click());
    const deny = options().find((option) => option.textContent === "거부");
    expect(deny).toBeDefined();
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      deny!.dispatchEvent(down);
      deny!.click();
    });
    expect(folderSelect.textContent).toContain("거부");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
