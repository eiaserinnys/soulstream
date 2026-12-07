import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerSessionConversationRoute } from "../src/session/session_conversation_routes.js";
import { readSessionConversation } from "../src/session/session_conversation_projection.js";

describe("session conversation route", () => {
  it("checks access before reading and returns the projected conversation", async () => {
    const app = Fastify();
    const read = vi.fn(async (sessionId: string) => ({ sessionId, session: null, busy: false, tool: null, items: [] }));
    const ensureAccess = vi.fn(async (request, reply) => {
      if (request.headers.authorization === "allowed") return true;
      reply.code(403).send({ detail: "forbidden" });
      return false;
    });
    registerSessionConversationRoute(app, { read, ensureAccess });
    expect((await app.inject({ method: "GET", url: "/api/sessions/a/conversation" })).statusCode).toBe(403);
    expect(read).not.toHaveBeenCalled();
    const response = await app.inject({ method: "GET", url: "/api/sessions/a/conversation?limit=50", headers: { authorization: "allowed" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ sessionId: "a", session: null, busy: false, tool: null, items: [] });
    expect(read).toHaveBeenCalledWith("a", "50");
    await app.close();
  });

  it("reads a bounded newest window and returns the latest items oldest first", async () => {
    const statements: string[] = [];
    const parameters: unknown[][] = [];
    const at = new Date("2026-11-07T10:00:00Z");
    const rows = [1, 2, 3, 4].map(id => ({ id, event_type: "assistant_message", payload: { content: `답 ${id}` }, created_at: at }));
    const sql = Object.assign(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      statements.push(strings.join("?"));
      parameters.push(values);
      return rows;
    }, { unsafe: (value: string) => value }) as unknown as Parameters<typeof readSessionConversation>[0];

    const result = await readSessionConversation(sql, "a", null, null, 2);

    expect(statements).toHaveLength(1);
    expect(statements[0]!.match(/ORDER BY id DESC LIMIT \?/g)).toHaveLength(2);
    expect(statements[0]!.trimEnd()).toMatch(/ORDER BY id$/);
    expect(parameters[0]!.filter(value => typeof value === "number")).toEqual([20, 50]);
    expect(result.items.map(item => item.id)).toEqual(["3", "4"]);
  });
});
