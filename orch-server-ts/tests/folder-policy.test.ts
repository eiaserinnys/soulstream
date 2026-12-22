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

import Fastify from "fastify";
import { registerBoardItemRoutes } from "../src/board/board_item_routes.js";
it("requires manage at source, edit at target and access to the moved subfolder", async () => {
  const app = Fastify();
  const folders = ["source", "target", "hidden"].map((id) => ({
    id,
    parent_folder_id: null,
  }));
  let policy = evaluateFolders("u", folders, []);
  registerBoardItemRoutes(app, {
    accessProvider: { resolveAccess: () => ({ restricted: true, policy }) },
    provider: {
      listFolders: () => folders,
      getBoardItemById: async (id: string) => ({
        id,
        folderId: "source",
        itemType: id,
        itemId: "hidden",
      }),
    } as never,
    host: { moveBoardItem: async () => ({}) } as never,
  });
  try {
    for (const [source, target, expected] of [
      ["edit", "edit", 403],
      ["manage", "use", 403],
      ["manage", "edit", 200],
    ] as const) {
      policy = evaluateFolders("u", folders, [
        { role_id: "r", resource_id: "source", level: source },
        { role_id: "r", resource_id: "target", level: target },
      ]);
      const move = (id: string) =>
        app.inject({
          method: "PATCH",
          url: "/api/board-items/" + id + "/folder",
          payload: { folderId: "target", idempotencyKey: "move" },
        });
      expect((await move("markdown")).statusCode).toBe(expected);
      expect((await move("subfolder")).statusCode).toBe(403);
    }
  } finally {
    await app.close();
  }
});

it("explains an ancestor deny that defeats nearer grants across roles", () => {
  const folders = [
    { id: "a", parent_folder_id: null },
    { id: "b", parent_folder_id: "a" },
    { id: "c", parent_folder_id: "b" },
  ];
  const deny = { role_id: "x", resource_id: "b", effect: "deny" } as const;
  const nearer = { role_id: "x", resource_id: "c", level: "none" } as const;
  const allow = { role_id: "y", resource_id: "c", level: "use" } as const;
  expect(evaluateFolders("user", folders, [nearer, allow]).allows("c", "use")).toBe(true);

  const policy = evaluateFolders("user", folders, [
    deny,
    nearer,
    allow,
    { role_id: "y", resource_id: null, level: "manage" },
  ]);
  expect(policy.visible).toEqual(["", "a"]);
  expect(policy.allows("b", "view")).toBe(false);
  expect(policy.allows("c", "use")).toBe(false);
  expect(policy.explain("c")).toEqual({
    level: "none",
    decidingEntry: deny,
    nearestEntries: [nearer, allow],
    denyingEntries: [deny],
  });
});
