import { describe, expect, it } from "vitest";
import { visibleConfigTabs } from "./configTabs";

describe("audit Settings tabs", () => {
  it("offers personal activity to everyone and audit search to Admins", () => {
    const member = visibleConfigTabs(false, key => key);
    const admin = visibleConfigTabs(true, key => key);
    expect(member.find(tab => tab.id === "my_activity")).toMatchObject({ group: "personal", adminOnly: false });
    expect(member.find(tab => tab.id === "audit_log")).toBeUndefined();
    expect(member.find(tab => tab.id === "agent_owners")).toBeUndefined();
    expect(visibleConfigTabs(false, key => key, false, ["agent_owners"]).some(tab => tab.id === "agent_owners")).toBe(false);
    expect(admin.find(tab => tab.id === "agent_owners")).toMatchObject({ group: "records", adminOnly: true });
    expect(admin.find(tab => tab.id === "my_activity")).toBeDefined();
    expect(admin.find(tab => tab.id === "audit_log")).toMatchObject({ group: "records", adminOnly: true });
  });
});

it("offers automation settings only to Admins under sessions", () => {
  expect(visibleConfigTabs(false, key => key).find(tab => tab.id === "automation")).toBeUndefined();
  expect(visibleConfigTabs(true, key => key).find(tab => tab.id === "automation")).toMatchObject({ group: "sessions", adminOnly: true });
});

it("adds only AI connections for backend and individual account managers", () => {
  const ordinary = visibleConfigTabs(false, key => key).map(tab => tab.id);
  expect(ordinary).not.toContain("coding_agents");
  for (const manageableBackends of [[], ["codex"]]) {
    const user = { manageableBackends, canManageAccounts: true };
    const extra = visibleConfigTabs(false, key => key, user.canManageAccounts).filter(tab => !ordinary.includes(tab.id));
    expect(extra.map(tab => tab.id)).toEqual(["coding_agents"]);
  }
});

it("adds exactly the granted Settings tabs to a person's tabs", () => {
  const pages = ["audit_log", "contradictions", "access_explain", "session_review", "card_dispatch", "summaries", "node_placement"];
  const baseline = visibleConfigTabs(false, key => key).map(tab => tab.id);
  for (const page of pages) {
    const tabs = visibleConfigTabs(false, key => key, false, [page]);
    expect(tabs.map(tab => tab.id).filter(id => !baseline.includes(id))).toEqual([page]);
  }
});
