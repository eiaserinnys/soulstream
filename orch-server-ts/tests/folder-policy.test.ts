import { expect, it } from "vitest";
import { evaluateFolders, levels } from "../src/board/folder_policy.js";
it("applies nearest entries before combining roles, including folder_root", () => {
  const folders = [
    { id: "a", parent_folder_id: null },
    { id: "b", parent_folder_id: "a" },
    { id: "c", parent_folder_id: "b" },
  ];
  const policy = evaluateFolders("user", folders, [
    { role_id: "x", resource_id: null, level: "manage" },
    { role_id: "x", resource_id: "b", level: "none" },
    { role_id: "y", resource_id: "c", level: "use" },
  ]);
  expect(policy.visible).toEqual(["", "a", "c"]);
  expect(policy.allows(null, "manage")).toBe(true);
  expect(policy.allows("b", "view")).toBe(false);
  expect(policy.allows("c", "use")).toBe(true);
  expect(policy.allows("c", "edit")).toBe(false);
});
it.each(levels)("enforces %s at every rung", (level) => {
  const p = evaluateFolders(
    "u",
    [{ id: "a", parent_folder_id: null }],
    [{ role_id: "r", resource_id: "a", level }],
  );
  for (const action of levels)
    if (action !== "none")
      expect(p.allows("a", action)).toBe(
        levels.indexOf(action) <= levels.indexOf(level),
      );
});
