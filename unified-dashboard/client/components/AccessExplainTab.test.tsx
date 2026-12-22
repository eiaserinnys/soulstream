/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { AccessExplainTab } from "./AccessExplainTab";
import { visibleConfigTabs } from "./config/configTabs";

enableReactAct();

it("shows the records tab only to Admins and displays the deciding role and folder", async () => {
  expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "access_explain")).toBe(false);
  expect(visibleConfigTabs(true, key => key).find(tab => tab.id === "access_explain")).toMatchObject({
    group: "records", adminOnly: true,
  });
  const decidingEntry = { role_id: "role", resource_id: "parent", effect: "deny" };
  const request = (async (url: string) => {
    if (url === "/api/admin/users") return Response.json({
      users: [{ id: "person", email: "person@example.test", displayName: null }],
      folders: [{ id: "child", name: "Child folder" }],
    });
    if (url.startsWith("/api/admin/access/explain")) return Response.json({
      level: "none", decidingEntry,
      roles: [{ id: "role", name: "Restricted role", nearestEntry: { role_id: "role", resource_id: "child", effect: "allow", level: "edit" } }],
      entryFolders: [{ id: "parent", name: "Archived parent" }, { id: "child", name: "Child folder" }],
    });
    if (url.startsWith("/api/admin/access/reach?userId=")) return Response.json({
      folders: [{ id: "archived", name: "Archived sibling", level: "view" }],
    });
    return Response.json({ users: [], folders: [] });
  }) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<AccessExplainTab request={request} />));
    const [person, folder] = container.querySelectorAll("select");
    await act(async () => {
      person!.value = "person";
      person!.dispatchEvent(new Event("change", { bubbles: true }));
      folder!.value = "child";
      folder!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("section strong")?.parentElement?.textContent)
      .toContain("Restricted role · Archived parent");
    expect(container.querySelector("section li")?.textContent).toContain("Restricted role · Child folder");
    expect(container.textContent).toContain("Archived sibling ·");
  } finally {
    await act(async () => root.unmount());
  }
});
