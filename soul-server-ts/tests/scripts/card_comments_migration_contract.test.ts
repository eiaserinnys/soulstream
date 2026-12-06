import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schemaPath = new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url);

describe("card comments schema contract", () => {
  it("defines card comments with cascade ownership, note kind, item link and card index", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).toContain("CREATE TABLE IF NOT EXISTS card_comments");
    expect(schema).toContain("id TEXT PRIMARY KEY");
    expect(schema).toContain("card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE");
    expect(schema).toMatch(/ALTER TABLE card_comments\s+ADD COLUMN IF NOT EXISTS item_id INTEGER/);
    expect(schema).toContain("CHECK (kind IN ('comment','spoken','note'))");
    expect(schema).toContain("CREATE INDEX IF NOT EXISTS idx_card_comments_card ON card_comments(card_id, created_at)");
  });
});
