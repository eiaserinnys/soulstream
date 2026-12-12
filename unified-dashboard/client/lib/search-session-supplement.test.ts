import { describe, expect, it, vi } from "vitest";

import { fetchMissingSessions } from "./search-session-supplement";

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response;
}

describe("fetchMissingSessions", () => {
  it("requests only unknown ids once with repeated session_id keys", async () => {
    const request = vi.fn().mockResolvedValue(jsonResponse({
      sessions: [{ agent_session_id: "b" }],
    }));

    const sessions = await fetchMissingSessions(
      ["a", "b", "a", "c"],
      new Set(["b"]),
      request,
    );

    expect(request).toHaveBeenCalledTimes(1);
    const url = new URL(String(request.mock.calls[0]?.[0]), "https://dashboard.test");
    expect(url.pathname).toBe("/api/sessions");
    expect(url.searchParams.getAll("session_id")).toEqual(["a", "c"]);
    expect(url.searchParams.get("limit")).toBe("2");
    expect(sessions).toEqual([{ agent_session_id: "b" }]);
  });

  it("does not request when every id is already known", async () => {
    const request = vi.fn();

    await expect(
      fetchMissingSessions(["a", "b"], new Set(["a", "b"]), request),
    ).resolves.toEqual([]);

    expect(request).not.toHaveBeenCalled();
  });
});
