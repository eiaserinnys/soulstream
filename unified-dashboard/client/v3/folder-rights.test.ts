import { describe, expect, it } from "vitest";
import { folderRights } from "./folder-rights";

describe("personal folder levels", () => {
  it.each([
    ["view", false, false, false], ["use", true, false, false],
    ["edit", true, true, false], ["manage", true, true, true],
  ] as const)("applies %s to this folder only", (level, use, edit, manage) => {
    const levels = { a: level };
    expect(folderRights(levels, "a")).toEqual({ use, edit, manage });
    expect(folderRights(levels, "new")).toEqual({ use:false, edit:false, manage:false });
  });
  it("keeps admin and legacy actions", () => {
    for (const levels of [null, undefined]) expect(folderRights(levels, "a").manage).toBe(true);
  });
});
