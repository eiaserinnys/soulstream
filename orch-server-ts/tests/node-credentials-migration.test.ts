import { expect, it } from "vitest";
import { currentIndexDdl, currentTableDdl } from "./helpers/schema_test_setup.js";

it("defines node credentials and one active credential per node in the canonical schema", () => {
  const table = currentTableDdl("node_credentials");
  expect(table).toContain("credential_id UUID PRIMARY KEY");
  expect(table).toContain("node_id TEXT NOT NULL");
  expect(table).toContain("company_pc BOOLEAN NOT NULL");
  expect(table).toContain("token_sha256 CHAR(64) NOT NULL UNIQUE");
  expect(table).toContain("revoked_at TIMESTAMPTZ");

  const activeNode = currentIndexDdl("uq_node_credentials_active_node");
  expect(activeNode).toContain("CREATE UNIQUE INDEX");
  expect(activeNode).toContain("ON node_credentials (node_id)");
  expect(activeNode).toContain("WHERE revoked_at IS NULL");
});
