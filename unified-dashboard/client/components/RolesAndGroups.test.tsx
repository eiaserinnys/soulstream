/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { RolesAndGroups } from "./RolesAndGroups";
import { visibleConfigTabs } from "./config/configTabs";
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

it("shows affected people and requires an explicit Save anyway", async () => {
  const { container, root } = createDomView();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      contradictions: [{
        key: "deny", kind: "deny", person: { email: "member@example.test" },
        roleName: "Developers", winnerRoleName: "Payroll", folderName: "Agents",
        winnerFolderName: "Payroll", entry: { level: "edit" },
      }],
    }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ id: "role" }));
  const reload = vi.fn(async () => {});
  try {
    await act(async () => root.render(
      <RolesAndGroups
        catalog={{ roles: [{ id: "role", name: "Developers", entries: [] }], groups: [], assignments: [] }}
        folders={[]}
        users={[]}
        request={request}
        reload={reload}
      />,
    ));
    const selector = container.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    await act(async () => selector.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(item => item.textContent === "Developers")!;
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      option.dispatchEvent(down);
      option.click();
    });
    const button = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent === label)!;
    await act(async () => button("역할 저장").click());
    expect(request).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("member@example.test");
    expect(button("수정")).toBeDefined();
    await act(async () => button("그래도 저장").click());
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toMatchObject({ confirmContradictions: true });
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows the Contradictions settings tab only to Admins", () => {
  expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "contradictions")).toBe(false);
  expect(visibleConfigTabs(true, key => key)).toContainEqual(expect.objectContaining({
    id: "contradictions", group: "records", adminOnly: true,
  }));
});
