import { expect, it } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { createTurnAccess } from "../src/session/turn_access.js";
import type { FastifyRequest } from "fastify";

const edit = (userId: string) => ({
  restricted: true,
  allowedFolderIds: ["f"],
  policy: evaluateFolders(
    userId,
    [{ id: "f", parent_folder_id: null }],
    [{ role_id: "r", resource_id: "f", level: "edit" }],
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

it("lets an editor interrupt but reserves turns and answers for owner, Admin and paired caller chain", async () => {
  const guard = createTurnAccess({
    auth: { configuredToken: "service", nodeCredentials: { resolve: () => ({ node_id: "n" }) } },
    read,
    resolveOwner: async () => ({ ownerEmail: "editor", callerInfo: {} }),
    access: {
      resolveAccess: async ({ request, accessEmail }: { request: FastifyRequest; accessEmail?: string }) => {
        const user = accessEmail ?? request.headers.user;
        return user === "admin" ? { restricted: false, allowedFolderIds: [] } : edit(String(user));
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
    );
  await expect(submit("editor", "/api/sessions/target/interrupt")).resolves.toBeDefined();
  for (const route of [
    "/api/sessions/target/intervene",
    "/api/sessions/target/message",
    "/api/sessions/target/respond",
    "/api/cards/c/questions/q/answer",
  ]) {
    await expect(submit("editor", route)).rejects.toMatchObject({ statusCode: 403 });
    await expect(submit("editor", route, "unrelated")).rejects.toMatchObject({ statusCode: 403 });
    await expect(submit("editor", route, "parent")).resolves.toMatchObject({ email: "editor" });
    for (const user of ["owner", "admin"]) await expect(submit(user, route)).resolves.toBeDefined();
  }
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
