import { expect, it } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { createTurnAccess } from "../src/session/turn_access.js";
import type { FastifyRequest } from "fastify";

const edit = (userId: string, level: "use" | "edit" = "edit") => ({
  restricted: true,
  allowedFolderIds: ["f"],
  policy: evaluateFolders(
    userId,
    [{ id: "f", kind: "normal" as const, home_user_id: null, parent_folder_id: null }],
    [{ role_id: "r", resource_id: "f", level }],
  ),
});
const root = { session_id: "parent", caller_session_id: null };
const target = { session_id: "target", caller_session_id: "parent" };
const read = async () => ({
  getSession: async (id: string) => ({
    session_id: id,
    node_id: "n",
    folder_id: "f",
    created_by_user_id: "owner",
  }),
  getSessionCallerChain: async (id: string) =>
    id === "target"
      ? { root: target, ancestors: [root] }
      : { root: { session_id: id, caller_session_id: null }, ancestors: [] },
});

it("lets editors steer and answer while preserving owner, Admin and paired caller access", async () => {
  const guard = createTurnAccess({
    auth: { configuredToken: "service", nodeCredentials: { resolve: () => ({ node_id: "n" }) } },
    read,
    resolveOwner: async (id: string) => ({ ownerEmail: id === "editor-session" ? "editor" : "use", callerInfo: {} }),
    access: {
      resolveAccess: async ({ request, accessEmail }: { request: FastifyRequest; accessEmail?: string }) => {
        const user = accessEmail ?? request.headers.user;
        return user === "admin" ? { restricted: false, allowedFolderIds: [] }
          : edit(String(user), user === "use" || user === "owner" ? "use" : "edit");
      },
    },
  } as unknown as Parameters<typeof createTurnAccess>[0]);
  const submit = (user: string, route: string, caller?: string) =>
    guard(
      {
        method: "POST",
        routeOptions: { url: route },
        headers: {
          user,
          ...(caller && { authorization: "Bearer paired", "x-soulstream-agent-session-id": caller }),
        },
        body: { callerInfo: { email: "owner" }, restricted_messaging: false },
      } as unknown as FastifyRequest,
      "target",
      route.endsWith("/interrupt"),
      !route.endsWith("/respond"),
    );
  await expect(submit("editor", "/api/sessions/target/interrupt")).resolves.toBeDefined();
  for (const route of [
    "/api/sessions/target/intervene",
    "/api/sessions/target/message",
    "/api/cards/c/questions/q/answer",
  ]) {
    await expect(submit("editor", route)).resolves.toBeDefined();
    await expect(submit("use", route)).rejects.toMatchObject({ statusCode: 403 });
    await expect(submit("editor", route, "editor-session")).resolves.toMatchObject({ email: "editor" });
    await expect(submit("use", route, "unrelated")).rejects.toMatchObject({ statusCode: 403 });
    await expect(submit("use", route, "parent")).resolves.toMatchObject({ email: "use" });
    for (const user of ["owner", "admin"]) await expect(submit(user, route)).resolves.toBeDefined();
  }
  await expect(submit("editor", "/api/sessions/target/respond")).rejects.toMatchObject({ statusCode: 403 });
});

it("accepts worker relays only on intervene with matching node identity", async () => {
  const guard = createTurnAccess({
    auth: { configuredToken: "service", nodeCredentials: { resolve: () => ({ node_id: "n" }) } },
    read, access: { resolveAccess: async () => edit("editor") },
  } as unknown as Parameters<typeof createTurnAccess>[0]);
  const send = (token: string, node: string, action: string) => guard({
    method: "POST", routeOptions: { url: "/api/sessions/:session_id/" + action },
    headers: { authorization: "Bearer " + token, "x-soulstream-node-id": node },
  } as unknown as FastifyRequest, "target");
  for (const token of ["service", "paired"]) {
    await expect(send(token, "n", "intervene")).resolves.toBeDefined();
    await expect(send(token, "n", "message")).rejects.toMatchObject({ statusCode: 403 });
  }
  await expect(send("paired", "other", "intervene")).rejects.toMatchObject({ statusCode: 403 });
});

it("refuses revoked and conflicting deliveries only on workers that can filter input", async () => {
  const { selectTurnAccounts } = await import("../src/session/session_command_router.js");
  const turn = (ids: string[], modern = true, custom = false) => selectTurnAccounts(ids,
    { nodeId: "n", capabilities: { steering_denial_v1: modern } }, async batch => {
      const accountIds = ["a", "b"].filter(key => batch.every(id => id === key));
      const scopes: import("../src/session/agent_effective_permission.js").AccountScopes = {
        claude: batch.length ? { kind: "accounts", accountIds } : { kind: "all" },
        codex: { kind: "all" },
        antigravity: { kind: "all" },
      };
      return { backend: "claude", accounts: { scopes, customEndpoint: () => custom, reportDenied: () => {} } };
    });
  expect(await turn(["revoked", "a", "b"])).toMatchObject({
    deniedDeliveryIds: ["revoked", "b"], accounts: { scopes: { claude: { accountIds: ["a"] } } },
  });
  expect(await turn(["a"], true, true)).toMatchObject({ deniedDeliveryIds: ["a"] });
  const legacy = await turn(["revoked", "a"], false);
  expect(legacy).not.toHaveProperty("deniedDeliveryIds");
  expect(legacy.accounts.scopes.claude).toEqual({ kind: "accounts", accountIds: [] });
});
