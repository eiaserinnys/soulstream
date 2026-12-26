import { describe, expect, it } from "vitest";
import { evaluateFolders, type Grant } from "../src/board/folder_policy.js";
import { planFolderImport } from "../src/atom/atom_permission_import.js";

const folder = (id: string, parent_folder_id: string | null) => ({
  id, kind: "normal" as const, home_user_id: null, parent_folder_id, name: id, cards: 2, sessions: 3,
});

describe("Atom folder import planning", () => {
  it("resets both role inheritance and proposed imports at People and each home", () => {
    const folders = [
      {...folder("people", null), kind:"people_root" as const},
      {...folder("own", "people"), kind:"home" as const, home_user_id:"person"},
      {...folder("other", "people"), kind:"home" as const, home_user_id:"other"},
      folder("child", "other"),
    ];
    const existing: Grant[] = [{role_id:"personal",resource_id:null,level:"manage"}];
    const plan = (requested: Map<string, "view">) => planFolderImport("person", folders, existing,
      requested, new Set(), new Set(), "personal");
    expect([...plan(new Map()).entries]).toEqual([]);
    const people = plan(new Map([["people","view"]]));
    expect([...people.entries]).toEqual([["people","view"]]);
    expect(people.changes.map(change => change.id)).toEqual(["people"]);
    const direct = plan(new Map([["other","view"]]));
    expect([...direct.entries]).toEqual([["other","view"]]);
    expect(direct.changes.map(change => change.id)).toEqual(["other","child"]);
  });

  it("preserves exclusions, existing higher levels, Atom none and Soulstream denies", () => {
    const folders = [
      folder("root", null),
      folder("excluded", "root"),
      folder("below-excluded", "excluded"),
      folder("higher", "root"),
      folder("atom-none", "root"),
      folder("denied", "root"),
    ];
    const existing: Grant[] = [
      { role_id: "shared", resource_id: "higher", level: "manage" },
      { role_id: "shared", resource_id: "denied", effect: "deny" },
    ];
    const plan = planFolderImport("person", folders, existing, new Map([["root", "edit"]]),
      new Set(["excluded"]), new Set(["atom-none"]));
    const policy = evaluateFolders("person", folders, [
      ...existing,
      ...Array.from(plan.entries, ([resource_id, level]) => ({ role_id: "personal", resource_id, level })),
    ]);
    expect(folders.map(({ id }) => policy.explain(id).level))
      .toEqual(["edit", "none", "edit", "manage", "none", "none"]);
    expect(plan.changes.map(({ id, cards, sessions }) => [id, cards, sessions]))
      .toEqual([["root", 2, 3], ["below-excluded", 2, 3]]);
    expect(plan.closed.map(({ reason }) => reason)).toEqual(["atom_none", "soulstream_deny"]);
  });
});
