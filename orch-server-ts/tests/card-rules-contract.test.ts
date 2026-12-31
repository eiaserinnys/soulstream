import { expect, test } from "vitest";
import { cardRulesSchema, resolveRules, matches } from "../src/cards/state/card_rules.js";

const preset = { version: 1, ruleSet: "independent-review@1" };
const rules = resolveRules(preset);
const inline = { version: 1, rules };
test("preset and inline resolve identically, with optional disabled ids", () => {
  expect(resolveRules(inline)).toEqual(rules);
  expect(resolveRules({ ...preset, disabled: ["require-pass"] })).toHaveLength(3);
  expect(resolveRules(undefined)).toEqual([]);
  expect(resolveRules({ ...inline, rules: [] })).toEqual([]);
});
const deny = rules[2]!;
test.each([
  { ...preset, extra: true },
  { ...preset, version: 2 },
  { ...inline, ...preset },
  { version: 1 },
  { ...preset, ruleSet: "missing" },
  { ...preset, disabled: ["missing"] },
  { ...inline, rules: [deny, deny] },
  ...[
    { id: " " },
    { trigger: { event: "transition_attempted", to: ["bad"] } },
    { when: [{ fact: "missing", eq: true }] },
    { when: [{ fact: "actor.kind", like: "user" }] },
    { trigger: rules[0]!.trigger },
    { effect: rules[0]!.effect },
    { effect: { type: "dispatch" } },
    { effect: { type: "notify" } },
  ].map((change) => ({ ...inline, rules: [{ ...deny, ...change }] })),
])("rejects invalid policy %#", (policy) => {
  expect(cardRulesSchema.safeParse(policy).success).toBe(false);
});

import Fastify from "fastify";
import { registerFolderWorkspaceRoutes } from "../src/folders/folder_workspace_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

test("unrestricted managing agents can read and change rules; restricted and unauthorized callers stay 403", async () => {
  const app = Fastify();
  const folder = { id: "folder", version: 1, settings: {} };
  let access: { restricted: boolean; allowedFolderIds?: string[] } = { restricted: false };
  let dashboardUser: string | null = "manager@example.org";
  const mutations: unknown[] = [];
  registerFolderWorkspaceRoutes(app, {
    provider: { listFolders: () => [folder] },
    accessProvider: { resolveAccess: () => access },
    resolveDashboardUserId: () => dashboardUser,
    cardServiceProvider: async () => ({ getFolderRow: async () => folder }),
    projectIdentityService: {
      mutateFromFolder: async (input: unknown) => {
        mutations.push(input);
        return { folder, operation: {} };
      },
    },
  } as unknown as FolderRouteOptions);
  const put = (headers: Record<string, string>) =>
    app.inject({
      method: "PUT",
      url: "/api/folders/folder",
      headers,
      payload: { expectedVersion: 1, idempotencyKey: "update", settings: { cardRules: preset } },
    });
  const get = (headers: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/folders/folder/card-rules", headers });
  try {
    expect((await put({ "x-soulstream-agent-session-id": "session" })).statusCode).toBe(200);
    expect(mutations.at(-1)).toMatchObject({ actor: { actorKind: "agent", actorSessionId: "session" } });
    expect((await get({ "x-soulstream-agent-session-id": "session" })).statusCode).toBe(200);
    expect((await put({})).statusCode).toBe(200);
    expect(mutations.at(-1)).toMatchObject({ actor: { actorKind: "user", actorUserId: "manager@example.org" } });
    expect((await get({})).statusCode).toBe(200);

    access = { restricted: true, allowedFolderIds: ["folder"] };
    expect((await put({ "x-soulstream-agent-session-id": "session" })).statusCode).toBe(403);
    expect((await get({ "x-soulstream-agent-session-id": "session" })).statusCode).toBe(403);
    expect((await put({})).statusCode).toBe(403);
    expect((await get({})).statusCode).toBe(403);

    access = { restricted: false };
    dashboardUser = null;
    expect((await put({})).statusCode).toBe(403);
    expect((await get({})).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

test("dashboard users bypass only deny effects in unconditional inline rules", () => {
  for (const rule of rules) {
    const to = rule.trigger.to?.[0] ?? "done";
    const from = ("from" in rule.trigger && rule.trigger.from?.[0]) || "running";
    const unconditional = { ...rule, when: [] };
    expect(matches(unconditional, from, to, { "actor.kind": "agent" })).toBe(true);
    expect(matches(unconditional, from, to, { "actor.kind": "user" })).toBe(rule.effect.type === "create_linked_card");
  }
});
