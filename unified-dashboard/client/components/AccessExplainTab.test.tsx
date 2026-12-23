/** @vitest-environment jsdom */
import { act } from "react";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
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
    if (url === "/api/admin/access/subjects") return Response.json({ agentProfiles: [], sessions: [] });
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
    const [person, , , folder] = container.querySelectorAll("select");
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

it("shows the deciding term for a selected agent profile and running session", async () => {
  const i18n = createI18n("en");
  const request = (async (url: string) => {
    if (url === "/api/admin/users") return Response.json({ users: [], folders: [{id: "F", name: "Folder"}] });
    if (url === "/api/admin/access/subjects") return Response.json({
      agentProfiles: [{id: "a", name: "Agent"}], sessions: [{id: "s", name: "Running session"}, {id: "d", name: "Delegate"}],
    });
    if (url.includes("agentProfileId=a")) return Response.json({ level: "view", decidingTerm: "owner" });
    if (url.includes("sessionId=s")) return Response.json({ level: "use", decidingTerm: "starter" });
    if (url.includes("sessionId=d")) return Response.json({
      level: "view", decidingTerm: "owner", decidingSessionId: "s",
      terms: [
        {kind: "owner", level: "manage", sessionId: "d"},
        {kind: "owner", level: "view", sessionId: "s"},
      ],
    });
    return Response.json({ users: [] });
  }) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}><AccessExplainTab request={request} /></I18nextProvider>,
    ));
    const [, profile, session, folder] = container.querySelectorAll("select");
    async function select(element: HTMLSelectElement, value: string) {
      await act(async () => {
        element.value = value;
        element.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await select(folder!, "F");
    await select(profile!, "a");
    expect(container.querySelector("section strong")?.parentElement?.textContent).toContain("Access is limited by Owner");
    await select(session!, "s");
    expect(profile!.value).toBe("");
    expect(container.querySelector("section strong")?.parentElement?.textContent).toContain("Access is limited by Session starter");
    await select(session!, "d");
    expect(container.querySelector("section strong")?.parentElement?.textContent)
      .toContain("Access is limited by Owner · Ancestor session (Running session)");
    const rows = [...container.querySelectorAll("section li")].map(row => row.textContent);
    expect(rows).toEqual([
      expect.stringContaining("Owner · Selected session (Delegate)"),
      expect.stringContaining("Owner · Ancestor session (Running session)"),
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});
