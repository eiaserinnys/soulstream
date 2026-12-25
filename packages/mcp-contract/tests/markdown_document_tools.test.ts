import { strict as assert } from "node:assert";
import { test } from "node:test";
import { z } from "zod";
import { boardTools } from "../src/board_tools.ts";

test("create_markdown_document accepts optional IDs with the HTTP validation rules", () => {
  const schema = z.object(boardTools.create_markdown_document.config.inputSchema);
  const args = { folder_id: "folder", title: "Document" };
  assert.equal(schema.parse(args).document_id, undefined);

  for (const document_id of [" decision:example ", "a".repeat(200)]) {
    assert.equal(schema.parse({ ...args, document_id }).document_id, document_id);
  }
  for (const document_id of ["", " \t ", "a".repeat(201)]) {
    assert.equal(schema.safeParse({ ...args, document_id }).success, false);
  }
});

test("update_markdown_document preserves an append payload and requires its version", () => {
  const schema = z.object(boardTools.update_markdown_document.config.inputSchema);
  const fields = { document_id: "doc", title: "Renamed", append: "\n\nNew entry" };
  assert.deepEqual(schema.parse({ ...fields, expected_version: 1 }), { ...fields, expected_version: 1 });
  assert.equal(schema.safeParse(fields).success, false);
  assert.equal(schema.safeParse({ ...fields, expected_version: 1, append: 4 }).success, false);
});
