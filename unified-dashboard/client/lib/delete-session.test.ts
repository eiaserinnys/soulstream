import { createI18n } from "@soulstream/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { deleteSessions } from "./delete-session";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["SESSION_NOT_FOUND", "The session was not found."],
  ["SESSION_DELETE_REJECTED", "The node rejected the request to delete the session."],
  ["SESSION_DELETE_REQUIRES_STOP", "Stop the session before deleting it."],
  ["SESSION_DELETE_NODE_CONNECTING", "Try again once the node connects."],
  ["FUTURE_CODE", "서버 응답 원문"],
])("uses the English deletion message for %s when available", async (code, expected) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code, message: "서버 응답 원문" } }, { status: 409 })));
  await expect(deleteSessions(["id"], createI18n("en").t)).rejects.toThrow(expected);
});

it("shows the status in the selected language when the server gives no details", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
  await expect(deleteSessions(["id"], createI18n("en").t)).rejects.toMatchObject({
    status: 503, message: "Could not delete the session (503).",
  });
});
