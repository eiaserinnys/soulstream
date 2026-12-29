import { expect, it } from "vitest";
import { inScope, terms } from "../src/librarian/team_scope.js";

it("requires an original position under the searched Knowledge root", () => {
  const mappings = new Map([
    ["root", true],
    ["other", false],
  ]);
  const skills = new Set(["personal"]);
  const match = { node_id: "leaf", is_symlink: false };
  for (const path of [[], ["outside"], ["root", "other"], ["root", "personal"]])
    expect(inScope(match, "root", path, mappings, skills)).toBe(false);
  expect(inScope({ ...match, is_symlink: true }, "root", ["root"], mappings, skills)).toBe(false);
  expect(inScope(match, "root", ["root", "child"], mappings, skills)).toBe(true);
});
it("keeps only plain words", () => {
  expect(terms('"one" OR -two AND (three)')).toBe("one two three");
  expect(terms("salary SALARY")).toBeNull();
  expect(terms("salary Salary range")).toBe("salary range");
  expect(terms("one OR ?")).toBeNull();
});
