import { describe, expect, it } from "vitest";
import { visibleConfigTabs } from "./configTabs";

describe("audit Settings tabs", () => {
  it("offers personal activity to everyone and audit search to Admins", () => {
    const member = visibleConfigTabs(false, key => key);
    const admin = visibleConfigTabs(true, key => key);
    expect(member.find(tab => tab.id === "my_activity")).toMatchObject({ group: "personal", adminOnly: false });
    expect(member.find(tab => tab.id === "audit_log")).toBeUndefined();
    expect(member.find(tab => tab.id === "agent_owners")).toBeUndefined();
    expect(admin.find(tab => tab.id === "agent_owners")).toMatchObject({ group: "records", adminOnly: true });
    expect(admin.find(tab => tab.id === "my_activity")).toBeDefined();
    expect(admin.find(tab => tab.id === "audit_log")).toMatchObject({ group: "records", adminOnly: true });
  });
});
