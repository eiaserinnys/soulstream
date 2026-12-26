import { describe, expect, it } from "vitest";
import { findContradictions, findBackendContradictions } from "../src/admin/contradictions.js";
import type { Grant } from "../src/board/folder_policy.js";

const person = { id: "user", email: "user@example.test" };
const folders = [{ id: "parent", kind: "normal" as const, home_user_id: null, parent_folder_id: null }, { id: "child", kind: "normal" as const, home_user_id: null, parent_folder_id: "parent" }];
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

it("names direct and group roles, accounts and independent actions for people and profiles", () => {
  const rows = [
    { roleId: "a", groups: null },
    { roleId: "b", groups: ["Team"] },
  ];
  const names = new Map([
    ["a", "Personal"],
    ["b", "Blocked"],
  ]);
  for (const level of ["use", "manage"] as const) {
    const account = {
      role_id: "a",
      backend_id: "claude",
      account_key: "a",
      account_label: "Home",
      level,
      effect: "allow" as const,
    };
    const block = {
      ...account,
      role_id: "b",
      effect: "deny" as const,
      account_key: null,
      account_label: null,
    };
    const computer = { ...account, backend_id: "antigravity", account_key: "node:Local" };
    const veto = { ...block, backend_id: "antigravity", account_key: "node:local" };
    expect(findBackendContradictions(person, [computer, veto], rows, names)).toHaveLength(1);
    const result = findBackendContradictions(person, [account, block], rows, names);
    expect(result).toMatchObject([
      {
        person,
        action: level,
        roleName: "Personal",
        winnerRoleName: "Blocked",
        winnerGroupNames: ["Team"],
        folderName: "Home",
        winnerFolderName: "claude",
      },
    ]);
    expect(
      findBackendContradictions(
        person,
        [account, { ...block, level: level === "use" ? "manage" : "use" }],
        rows,
        names,
      ),
    ).toEqual([]);
    expect(
      findBackendContradictions(
        person,
        [
          { ...account, account_key: null },
          { ...block, account_key: "a" },
        ],
        rows,
        names,
      ),
    ).toEqual([]);
    expect(
      findBackendContradictions(person, [account, { ...block, account_key: "a" }], rows, names),
    ).toHaveLength(1);
    const profile = { id: "profile", email: "Assistant" };
    expect(
      findBackendContradictions(profile, [account, { ...block, role_id: "a" }], rows, names),
    ).toMatchObject([{ person: profile, kind: "same-role-deny" }]);
  }
});
