import { describe, expect, it } from "vitest";
import { findContradictions } from "../src/admin/contradictions.js";
import type { Grant } from "../src/board/folder_policy.js";

const person = { id: "user", email: "user@example.test" };
const folders = [{ id: "parent", parent_folder_id: null }, { id: "child", parent_folder_id: "parent" }];
const allow = { role_id: "team", resource_id: "child", level: "edit" } satisfies Grant;
const deny = { role_id: "hidden", resource_id: "parent", effect: "deny" } satisfies Grant;
const defaults = { role_id: "default", resource_id: null, level: "manage" } satisfies Grant;

describe("permission contradictions", () => {
  it("names an ancestor deny from another role as the winner", () => {
    expect(findContradictions(person, folders, [allow, deny], [])).toMatchObject([
      { kind: "deny", person, entry: allow, winner: deny },
    ]);
  });

  it("finds an allow nested under a deny from the same role", () => {
    const sameRoleDeny = { ...deny, role_id: allow.role_id };
    expect(findContradictions(person, folders, [allow, deny, sameRoleDeny], [])).toMatchObject([
      { kind: "same-role-deny", winner: sameRoleDeny },
    ]);
  });

  it("finds a None entry outgranted by another role", () => {
    expect(findContradictions(person, folders, [{ ...allow, level: "none" }, defaults], [])).toMatchObject([
      { kind: "shadowed-none", winner: defaults },
    ]);
  });

  it("finds a role assigned both directly and through a group", () => {
    expect(findContradictions(person, folders, [], [{ roleId: "team", direct: true, viaGroup: true }]))
      .toMatchObject([{ kind: "duplicate-assignment", roleId: "team", person }]);
  });

  it("treats a positive grant outgranted by Default users as information only", () => {
    expect(findContradictions(person, folders, [defaults], [])).toEqual([]);
    expect(findContradictions(person, folders, [defaults, allow], [])).toMatchObject([
      { kind: "no-effect", winner: defaults },
    ]);
  });
});
