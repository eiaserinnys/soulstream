import { describe, expect, it } from "vitest";

import {
  AdminUsersRouteError,
  createLiveAdminUsersRepository,
} from "../src/index.js";
import { createSequentialSqlHarness, normalizeSql, resolverFor } from "./sql_test_helpers.js";

const createdAt = new Date("2026-07-10T00:00:00.000Z");

const userRow = {
  email: "user@example.com",
  display_name: "User",
  is_admin: false,
  id:"u",
  created_at: createdAt,
  created_by: "admin@example.com",
};

describe("live admin users repository", () => {
  it("lists and resolves the Python users table projection", async () => {
    const harness = createSequentialSqlHarness([[userRow], [userRow], [{role_id:"role",resource_id:"folder-a",level:"manage"}],[{id:"folder-a",parent_folder_id:null}]]);
    const repository = createLiveAdminUsersRepository({
      sqlResolver: resolverFor(harness.sql),
    });

    await expect(repository.listUsers()).resolves.toEqual([{
      email: "user@example.com",
      displayName: "User",
      isAdmin: false,
      id:"u",
      createdAt: "2026-07-10T00:00:00.000Z",
      createdBy: "admin@example.com",
    }]);
    await expect(repository.findUserByEmail(" User@Example.COM ")).resolves.toEqual({
      email: "user@example.com",
      isAdmin: false,
      id:"u",policy:expect.objectContaining({userId:"u",visible:["folder-a"]}),allowedFolderIds:["folder-a"],
    });

    expect(normalizeSql(harness.calls[0]?.text)).toContain(
      "SELECT id, email, display_name, is_admin, created_at, created_by FROM users ORDER BY email",
    );
    expect(normalizeSql(harness.calls[1]?.text)).toContain(
      "FROM users WHERE email = ? LIMIT 1",
    );
    expect(harness.calls[1]?.values).toEqual(["user@example.com"]);
  });

  it("updates only supplied fields while preserving the existing Python row", async () => {
    const updatedRow = {
      ...userRow,
      display_name: null,
      is_admin: false,
    };
    const harness = createSequentialSqlHarness([[userRow], [updatedRow]]);
    const repository = createLiveAdminUsersRepository({
      sqlResolver: resolverFor(harness.sql),
    });

    await expect(repository.updateUser("user@example.com", {
      displayName: "   ",
      isAdmin: null,
    })).resolves.toMatchObject({
      displayName: null,
      isAdmin: false,
    });

    expect(normalizeSql(harness.calls[1]?.text)).toContain(
      "UPDATE users SET display_name = ?, is_admin = ? WHERE email = ? RETURNING",
    );
    expect(harness.calls[1]?.values).toEqual([
      null,
      false,
      "user@example.com",
    ]);
  });

  it("maps missing update and delete targets to Python 404 errors", async () => {
    const updateHarness = createSequentialSqlHarness([[]]);
    const updateRepository = createLiveAdminUsersRepository({
      sqlResolver: resolverFor(updateHarness.sql),
    });
    await expect(
      updateRepository.updateUser("missing@example.com", { displayName: "Missing" }),
    ).rejects.toMatchObject({
      code: "USER_NOT_FOUND",
      message: "User not found",
      statusCode: 404,
    });

    const deleteHarness = createSequentialSqlHarness([[]]);
    const deleteRepository = createLiveAdminUsersRepository({
      sqlResolver: resolverFor(deleteHarness.sql),
    });
    await expect(deleteRepository.deleteUser("missing@example.com")).rejects.toMatchObject({
      code: "USER_NOT_FOUND",
      message: "User not found",
      statusCode: 404,
    });
    expect(normalizeSql(deleteHarness.calls[0]?.text)).toContain(
      "DELETE FROM users WHERE email = ? RETURNING email",
    );
  });

  it("checks whether another admin remains with the Python exclusion query", async () => {
    const harness = createSequentialSqlHarness([[{ count: "1" }], [{ count: "0" }]]);
    const repository = createLiveAdminUsersRepository({
      sqlResolver: resolverFor(harness.sql),
    });

    await expect(repository.canRemoveAdmin("admin@example.com")).resolves.toBe(true);
    await expect(repository.canRemoveAdmin("admin@example.com")).resolves.toBe(false);
    expect(normalizeSql(harness.calls[0]?.text)).toContain(
      "SELECT COUNT(*) AS count FROM users WHERE is_admin = TRUE AND email <> ?",
    );
    expect(harness.calls[0]?.values).toEqual(["admin@example.com"]);
  });
});

expect(AdminUsersRouteError).toBeDefined();
