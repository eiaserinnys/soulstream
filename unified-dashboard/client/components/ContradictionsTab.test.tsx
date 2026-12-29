/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { ContradictionsTab } from "./ContradictionsTab";
enableReactAct();

it("names backend, grouped account, folder and profile conflicts", async () => {
  const view = createDomView();
  const base = { kind: "deny", person: { email: "Jo" }, roleName: "Readers", winnerRoleName: "Restricted" };
  const entry = { backend_id: "claude" };
  const conflicts = [
    { entry, winner: entry, action: "use" },
    {
      person: { email: "Build agent" },
      entry: { ...entry, account_label: "team@example.org" },
      winner: entry,
      action: "manage",
      groupNames: ["Team"],
      winnerGroupNames: ["Guests"],
    },
    { folderName: "Payroll", winnerFolderName: "Work" },
    { profileScope: true, folderName: "Reviewer", winnerFolderName: "Bots" },
    {
      entry: { backend_id: "antigravity", account_key: "node:Studio", account_label: "Antigravity · Studio" },
      winner: { backend_id: "antigravity", account_key: "node:Studio" },
      action: "use",
    },
  ].map((item, key) => ({ ...base, key, ...item }));
  try {
    await act(async () =>
      view.root.render(<ContradictionsTab request={async () => Response.json({ contradictions: conflicts })} />),
    );
    const rows = [...view.container.querySelectorAll("li")].map((row) => row.textContent);
    expect(rows[0]).toContain("Claude");
    for (const text of ["Build agent", "team@example.org", "Readers", "Restricted", "Team", "Guests", "설정"])
      expect(rows[1]).toContain(text);
    expect(rows[2]).toContain("Payroll");
    expect(rows[3]).toContain("Reviewer");
    expect(rows[1]).toContain("Claude · team@example.org");
    expect(rows[4]).toContain("Antigravity · Studio");
    expect(rows[4]).toContain("Antigravity · node:Studio");
    expect(rows[4]).not.toContain("Antigravity · Antigravity");
  } finally {
    await act(async () => view.root.unmount());
    view.container.remove();
  }
});
