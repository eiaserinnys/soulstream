import { strict as assert } from "node:assert";
import { test } from "node:test";
import { z } from "zod";
import { cardTools } from "../src/card_tools.ts";

const tool = cardTools.create_card;
const input = z.object(tool.config.inputSchema).strict();
const base = { folder_id: "folder-1", title: "Card", request: "Request" };

test("create_card rejects unknown fields at both levels", () => {
  assert.equal(tool.strictInputSchema, true);
  for (const [extra, path, key] of [
    [{ assignee_kind: "agent" }, [], "assignee_kind"],
    [{ assignee_agent_id: "agent-q" }, [], "assignee_agent_id"],
    [{ agent_id: "agent-q" }, [], "agent_id"],
    [{ assignee: { kind: "agent", agentId: "agent-q" } }, ["assignee"], "agentId"],
  ] as const) {
    const parsed = input.safeParse({ ...base, ...extra });
    assert.equal(parsed.success, false);
    assert.deepEqual(parsed.error.issues.map(issue => ({
      code: issue.code, path: issue.path, keys: "keys" in issue ? issue.keys : undefined,
    })), [{ code: "unrecognized_keys", path, keys: [key] }]);
  }
});

test("create_card preserves explicit, null, and omitted assignees", () => {
  const assignee = { kind: "agent", agent_id: "agent-q" };
  assert.deepEqual(input.parse({ ...base, assignee }).assignee, assignee);
  assert.equal(input.parse({ ...base, assignee: null }).assignee, null);
  assert.equal(Object.hasOwn(input.parse(base), "assignee"), false);
});
