import { describe, expect, it, vi } from "vitest";
import { createI18n } from "@soulstream/i18n";

import { createPersistentSessionsApi, PersistentSessionError, type PersistentInstruction } from "./persistent-sessions";

const instruction: PersistentInstruction = {
  id: "instruction-1",
  text: "간결하게 답합니다.",
  source_turns: ["T195", "T210"],
  created_at: "2026-10-06T10:00:00.000Z",
  updated_at: "2026-10-06T11:00:00.000Z",
  origin: "user",
};

it.each([
  ["no_model", "No models are available. Connect a coding agent first."],
  ["no_agent", "No agent is configured for the default persistent session."],
])("localizes a %s bootstrap failure from its code and reason", async (reason, message) => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    error: { code: "bootstrap_unavailable", message: "서버가 거절했습니다" },
    reason,
  }, { status: 409 }));
  const api = createPersistentSessionsApi(request, createI18n("en").t);
  await expect(api.bootstrap()).rejects.toMatchObject({ status: 409, code: "bootstrap_unavailable", message });
});

describe("persistent instruction API", () => {
  it('dismisses a report through the authenticated session/key route and returns the full board', async () => {
    const result = { ok: true, changed: true, entries: [], persistent_report: [] };
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result));
    await expect(createPersistentSessionsApi(request).dismissReport('session/a', 'report-one')).resolves.toEqual(result);
    expect(request).toHaveBeenCalledWith('/api/persistent-sessions/session%2Fa/reports/report-one', { credentials: 'same-origin', method: 'DELETE', headers: { Accept: 'application/json' } });
  });
  it("loads active instructions with the wrapped response", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ instructions: [instruction] }));
    const api = createPersistentSessionsApi(request);

    await expect(api.listInstructions("session/a")).resolves.toEqual({ instructions: [instruction] });
    expect(request).toHaveBeenCalledWith("/api/persistent-sessions/session%2Fa/instructions", {
      credentials: "same-origin",
      method: "GET",
      headers: { Accept: "application/json" },
    });
  });

  it("adds and edits an instruction through the session-scoped routes", async () => {
    const updated = { ...instruction, text: "짧게 답합니다.", updated_at: "2026-10-06T12:00:00.000Z" };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ instruction }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ instruction: updated }))
      .mockResolvedValueOnce(Response.json({ instruction: { ...updated, status: "removed" } }));
    const api = createPersistentSessionsApi(request);

    await expect(api.addInstruction("session/a", "간결하게 답합니다.")).resolves.toEqual({ instruction });
    await expect(api.updateInstruction("session/a", "instruction/1", { text: "짧게 답합니다." })).resolves.toEqual({ instruction: updated });
    await expect(api.updateInstruction("session/a", "instruction/1", { status: "removed" })).resolves.toEqual({ instruction: { ...updated, status: "removed" } });

    expect(request.mock.calls.slice(0, 2)).toEqual([
      ["/api/persistent-sessions/session%2Fa/instructions", expect.objectContaining({ method: "POST", body: JSON.stringify({ text: "간결하게 답합니다." }) })],
      ["/api/persistent-sessions/session%2Fa/instructions/instruction%2F1", expect.objectContaining({ method: "PUT", body: JSON.stringify({ text: "짧게 답합니다." }) })],
    ]);
    expect(request.mock.calls[2]?.[1]).toEqual(expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ status: "removed" }),
    }));
  });

  it("preserves the cap_reached error code from the server response", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: "cap_reached" }, { status: 409 }));
    const api = createPersistentSessionsApi(request);

    await expect(api.addInstruction("session/a", "추가 지시")).rejects.toMatchObject({
      status: 409,
      code: "cap_reached",
    } satisfies Partial<PersistentSessionError>);
  });
});

it.each([
  ["en", "bootstrap_unavailable", "model_missing", { model: "Model A", node: "Node B" }, "Default model Model A is unavailable on Node B."],
  ["ja", "bootstrap_unavailable", "profile_missing", { profile: "Agent A", node: "Node B" }, "ノード Node B にプロファイル Agent A がありません。"],
  ["en", "bootstrap_disabled", undefined, undefined, "Default persistent session creation is disabled."],
  ["en", "INVALID_MODEL_PRESET", "no_connected_node", undefined, "No nodes are connected. Connect a node and try again."],
  ["en", "bootstrap_unavailable", "future_reason", {}, "서버 원문"],
] as const)("displays the %s %s %s response", async (language, code, reason, values, message) => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    error: { code, message: "서버 원문" }, reason, values,
  }, { status: code === "INVALID_MODEL_PRESET" ? 422 : 409 }));
  const api = createPersistentSessionsApi(request, createI18n(language).t);
  const result = code === "INVALID_MODEL_PRESET"
    ? api.create({ display_name: "PAS", agent_id: "agent", initial_instruction: "", settings: { default_model: { model_preset: "model-a", reasoning_effort: null } } })
    : api.bootstrap();
  await expect(result).rejects.toMatchObject({ code, message });
});
