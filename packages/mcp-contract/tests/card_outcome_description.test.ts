import { strict as assert } from "node:assert";
import { test } from "node:test";
import { z } from "zod";
import { cardTools } from "../src/card_tools.ts";

type JsonSchemaNode = {
  description?: string;
  anyOf?: JsonSchemaNode[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
};

const statusSchema = z.toJSONSchema(z.object(cardTools.set_card_status.config.inputSchema)) as JsonSchemaNode;
const reviewSchema = z.toJSONSchema(z.object(cardTools.request_card_review.config.inputSchema)) as JsonSchemaNode;
const linksSchema = z.toJSONSchema(z.object(cardTools.set_card_links.config.inputSchema)) as JsonSchemaNode;

const descriptionsWithin = (node?: JsonSchemaNode): string[] => {
  if (!node) return [];
  return [node.description, ...(node.anyOf ?? []).map(branch => branch.description)]
    .filter((value): value is string => typeof value === "string");
};
const outcomeDescriptions = (schema: JsonSchemaNode) => descriptionsWithin(schema.properties?.outcome);
const onOutcomeDescriptions = (schema: JsonSchemaNode) => descriptionsWithin(schema.properties?.links?.items?.properties?.on_outcome);

const statusInput = z.object(cardTools.set_card_status.config.inputSchema);
const reviewInput = z.object(cardTools.request_card_review.config.inputSchema);
const linksInput = z.object(cardTools.set_card_links.config.inputSchema);

const statusBase = { card_id: "card-1", caller_session_id: "session-1", status: "done", expected_version: 1, idempotency_key: "key-1" };
const reviewBase = { card_id: "card-1", caller_session_id: "session-1", report: "끝났습니다" };
const linksBase = { card_id: "card-1", caller_session_id: "session-1" };

test("set_card_status, request_card_review, set_card_links expose the 24-character outcome limit", () => {
  assert.ok(outcomeDescriptions(statusSchema).some(description => description.includes("24자")));
  assert.ok(outcomeDescriptions(reviewSchema).some(description => description.includes("24자")));
  assert.ok(onOutcomeDescriptions(linksSchema).some(description => description.includes("24자")));
});

test("outcome accepts 24 characters and rejects 25", () => {
  const text24 = "가".repeat(24);
  const text25 = "가".repeat(25);
  assert.equal(statusInput.safeParse({ ...statusBase, outcome: text24 }).success, true);
  assert.equal(statusInput.safeParse({ ...statusBase, outcome: text25 }).success, false);
  assert.equal(reviewInput.safeParse({ ...reviewBase, outcome: text24 }).success, true);
  assert.equal(reviewInput.safeParse({ ...reviewBase, outcome: text25 }).success, false);
  const links24 = { ...linksBase, links: [{ to_card_id: "card-2", on_status: "done", on_outcome: text24 }] };
  const links25 = { ...linksBase, links: [{ to_card_id: "card-2", on_status: "done", on_outcome: text25 }] };
  assert.equal(linksInput.safeParse(links24).success, true);
  assert.equal(linksInput.safeParse(links25).success, false);
});
