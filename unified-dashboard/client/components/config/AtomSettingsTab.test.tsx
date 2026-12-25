/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../../tests/dom_test_helpers";
import { AtomSettingsTab } from "./AtomSettingsTab";
import { visibleConfigTabs } from "./configTabs";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("puts Atom in the Admin agents settings group", () => {
  expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "atom")).toBe(false);
  expect(visibleConfigTabs(true, key => key).find(tab => tab.id === "atom")?.group).toBe("agents");
});

it("submits the key once and refreshes the redacted connection", async () => {
  enableReactAct();
  const view = createDomView();
  let saved = false;
  const request = vi.fn<typeof fetch>(async (path, options) => {
    if (path === "/api/admin/atom/branches") return Response.json([]);
    if (options?.method === "PUT") {
      saved = true;
      return new Response(null, { status: 204 });
    }
    return Response.json(saved
      ? { enabled: true, version: 1, state: "connected", issuer: "none" }
      : { enabled: true, version: null, state: "disconnected" });
  });
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.textContent).toContain("settings.atom.intro");
    const input = view.container.querySelector<HTMLInputElement>('input[type="password"]')!;
    input.value = "fixture_key";
    await act(async () => input.form!.requestSubmit());
    expect(request.mock.calls[1]).toEqual(["/api/admin/atom/connection", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: null, key: "fixture_key" }),
    }]);
    expect(input.value).toBe("");
    expect(view.container.textContent).toContain("settings.atom.issuer.none");
    expect(view.container.textContent).not.toContain("fixture_key");
  } finally {
    await view.dispose();
  }
});

it("keeps existing mappings visible while Atom is unavailable", async () => {
  enableReactAct();
  const view = createDomView();
  const request = vi.fn<typeof fetch>(async () => Response.json({
    enabled: true, version: 2, state: "unavailable",
    folders: [{ id: "folder", name: "Folder title" }],
    mappings: [{ folderId: "folder", branchId: "branch", branchTitle: "Saved branch" }],
  }));
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.textContent).toContain("settings.atom.state.unavailable");
    expect(view.container.textContent).toContain("Saved branch");
    expect(view.container.textContent).not.toContain("settings.atom.error.branch_missing");
  } finally {
    await view.dispose();
  }
});

it("loads child branches on demand and retries a failed branch read", async () => {
  enableReactAct();
  const view = createDomView();
  const root = { id: "north", title: "North", hasChildren: true };
  const child = { id: "rules", title: "Rules", hasChildren: false };
  let failed = true;
  const request = vi.fn<typeof fetch>(async path => {
    if (path === "/api/admin/atom/branches") return Response.json([root]);
    if (path === "/api/admin/atom/branches?parent=north") {
      return failed ? new Response(null, { status: 502 }) : Response.json([child]);
    }
    return Response.json({
      enabled: true, version: 2, state: "connected",
      mappings: [{ folderId: "folder", branchId: child.id, branchTitle: "North / Rules" }],
    });
  });
  const button = (name: string) => [...view.container.querySelectorAll("button")]
    .find(element => element.textContent === "settings.atom." + name)!;
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/admin/atom", "/api/admin/atom/branches"]);
    const select = view.container.querySelectorAll("select")[1]!;
    await act(async () => {
      select.value = root.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("openBranch").click());
    expect(view.container.textContent).toContain("settings.atom.state.connected");
    expect(view.container.textContent).toContain("settings.atom.error.branch_load");
    expect(view.container.textContent).toContain("North / Rules");
    failed = false;
    await act(async () => button("retry").click());
    expect([...select.options].find(option => option.value === child.id)?.disabled).toBe(true);
    await act(async () => button("parentBranch").click());
    expect(select.value).toBe(root.id);
  } finally {
    await view.dispose();
  }
});

it("warns before saving a key for a changed server", async () => {
  enableReactAct();
  const view = createDomView();
  const request = vi.fn<typeof fetch>(async () => Response.json({
    enabled: true, version: 2, state: "server_changed",
  }));
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.querySelector("form")?.textContent).toContain("settings.atom.serverChangedDetail");
  } finally {
    await view.dispose();
  }
});
