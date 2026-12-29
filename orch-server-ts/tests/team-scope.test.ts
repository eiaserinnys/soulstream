import { expect, it } from "vitest";
import { inScope, scopedMatches, terms } from "../src/librarian/team_scope.js";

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

it("keeps matches from readable Knowledge branches when another search fails", async () => {
  const readable = "10000000-0000-4000-8000-000000000001";
  const unreadable = "10000000-0000-4000-8000-000000000002";
  const card = "10000000-0000-4000-8000-000000000003";
  const roots = [unreadable, readable];
  const sql = (async (query: TemplateStringsArray) =>
    query[0]?.includes("atom_branch_mappings")
      ? roots.map(atom_node_id => ({ atom_node_id, inside: true }))
      : []) as unknown as Parameters<typeof scopedMatches>[0];
  const tree = new Map(roots.map(root => [root, { ancestorIds: [] }]));
  const failure = new Error("Unreadable branch");
  const result = await scopedMatches(sql, tree, async root => {
    if (root === unreadable) throw failure;
    return [{ card_id: card, node_id: readable, is_symlink: false }];
  });
  expect(result).toEqual(new Set([card]));
  await expect(scopedMatches(sql, tree, async () => { throw failure; })).rejects.toBe(failure);
});
