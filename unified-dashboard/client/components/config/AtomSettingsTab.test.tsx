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
  const request = vi.fn<typeof fetch>(async (_path, options) => {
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

it("shows distinct paths for duplicate titles and keeps connection status when branch loading fails", async () => {
  enableReactAct();
  const view = createDomView();
  const north = { id: "north-rules", label: "North / Rules", ancestorIds: ["north"] };
  const south = { id: "south-rules", label: "South / Rules", ancestorIds: ["south"] };
  let failed = true;
  const request = vi.fn<typeof fetch>(async () => Response.json({
    enabled: true, version: 2, state: "connected",
    folders: [{ id: "folder", name: "Folder title" }],
    mappings: [{ folderId: "folder", branchId: north.id, branchTitle: north.label }],
    ...(failed ? { branchLoadFailed: true } : { branches: [north, south] }),
  }));
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.textContent).toContain("settings.atom.state.connected");
    expect(view.container.textContent).toContain("settings.atom.error.branch_load");
    expect(view.container.textContent).toContain(north.label);
    expect(view.container.textContent).not.toContain("settings.atom.error.branch_missing");
    failed = false;
    const retry = [...view.container.querySelectorAll("button")].find(button => button.textContent === "settings.atom.retry");
    await act(async () => retry!.click());
    const options = [...view.container.querySelectorAll("option")];
    expect(options.find(option => option.value === north.id)?.disabled).toBe(true);
    expect(options.find(option => option.value === south.id)?.textContent).toBe(south.label);
    expect(view.container.querySelector("li")?.textContent).toContain(north.label);
  } finally {
    await view.dispose();
  }
});
