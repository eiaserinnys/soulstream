import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { classifyMigrationSql } from "../../../packages/db-schema/scripts/migration-additive.mjs";
import { loadMigrationManifest } from "../../../packages/db-schema/scripts/migration-contract.mjs";
import { serializeCardRow } from "../../src/folders/folder_contracts.js";
test("additive migration", async () => {
  expect(
    classifyMigrationSql(
      readFileSync(
        new URL("../../../packages/db-schema/sql/migrations/065_automation_foundation.sql", import.meta.url),
        "utf8",
      ),
    ).additive,
  ).toBe(true);
  await loadMigrationManifest();
});
test("private context", () =>
  expect(serializeCardRow({ id: "c", automation_context: { hop: 1 } })).toEqual({ id: "c" }));
