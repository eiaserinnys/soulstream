import { afterEach, describe, expect, it, vi } from "vitest";

import type { McpRuntime, OrchProxyConfig } from "../../src/mcp/runtime.js";
import {
  preflightModelPreset,
  preflightModelPresetFallbacks,
} from "../../src/mcp/tools/model_preset_preflight.js";

const orch: OrchProxyConfig = {
  baseUrl: "https://orch.example.test",
  headers: { authorization: "Bearer test-token" },
};

function makeLogger(): McpRuntime["logger"] {
  return { warn: vi.fn() } as unknown as McpRuntime["logger"];
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preflightModelPreset", () => {
  it("orch 목록 조회가 성공했는데 없는 Antigravity 프리셋은 거부하고, 조회 실패면 통과시킨다", async () => {
    const isAntigravityPreset = (id: string) => id === "gemini-4-argon";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [{ id: "claude-sigma", available: true, reason: null }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const input = { nodeId: "node-one", orch, logger: makeLogger(), isAntigravityPreset };

    const rejected = await preflightModelPreset({ ...input, selectedPresetId: "gemini-4-argon" });
    expect(rejected).toContain("gemini-4-argon");
    expect(rejected).toContain("Antigravity");
    await expect(preflightModelPreset({ ...input, selectedPresetId: "claude-sigma" })).resolves.toBeNull();
    await expect(preflightModelPreset({ ...input, selectedPresetId: "unlisted-claude" })).resolves.toBeNull();

    fetchMock.mockRejectedValue(new Error("orch down"));
    await expect(preflightModelPreset({ ...input, selectedPresetId: "gemini-4-argon" })).resolves.toBeNull();
  });

  it("limit_rejected preset은 사유와 해제 시각을 포함한 오류를 돌려준다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [{
        id: "claude-sigma",
        available: false,
        reason: "limit_rejected",
        reason_label: "5시간 한도 거부 중",
        resets_at: "2026-10-12T04:00:00.000Z",
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node / one",
      orch,
      logger,
      selectedPresetId: "claude-sigma",
    })).resolves.toBe(
      "Model preset 'claude-sigma' is unavailable on node node / one: 5시간 한도 거부 중 (resets_at: 2026-10-12T04:00:00.000Z)",
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://orch.example.test/api/nodes/node%20%2F%20one/model-presets");
    expect(options?.method).toBe("GET");
    expect(options?.body).toBeUndefined();
    expect(options?.headers).toMatchObject(orch.headers);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("limit_rejected면 refresh=1로 한 번 다시 읽고 풀렸으면 진행하며, 한도 까닭이 없으면 한 번만 읽는다", async () => {
    const entry = (available: boolean, reason: string | null) => jsonResponse({
      model_presets: [{ id: "claude-sigma", available, reason }],
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(entry(false, "limit_rejected"))
      .mockResolvedValueOnce(entry(true, null))
      .mockResolvedValueOnce(entry(true, null));
    vi.stubGlobal("fetch", fetchMock);
    const input = { nodeId: "node-one", orch, logger: makeLogger(), selectedPresetId: "claude-sigma" };

    await expect(preflightModelPreset(input)).resolves.toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://orch.example.test/api/nodes/node-one/model-presets",
      "https://orch.example.test/api/nodes/node-one/model-presets?refresh=1",
    ]);

    await expect(preflightModelPreset(input)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reason_label과 resets_at이 없으면 기본 사유만 돌려준다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [{
        id: "codex-max",
        available: false,
        reason: "limit_rejected",
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger: makeLogger(),
      selectedPresetId: "codex-max",
    })).resolves.toBe(
      "Model preset 'codex-max' is unavailable on node node-one: 한도 거부 중",
    );
  });

  it("광고가 available이어도 소진된 Codex 프리셋은 한도 소진으로 거부한다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [{
        id: "codex-max",
        backend: "codex",
        available: true,
        reason: "quota_exhausted",
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger: makeLogger(),
      selectedPresetId: "codex-max",
    })).resolves.toBe(
      "Model preset 'codex-max' is unavailable on node node-one: 한도 소진",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("같은 quota_exhausted 광고라도 backend가 claude면 거부하지 않는다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [{
        id: "claude-max",
        backend: "claude",
        available: true,
        reason: "quota_exhausted",
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger,
      selectedPresetId: "claude-max",
    })).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    { available: true, reason: "quota_exhausted" },
    { available: false, reason: "not_authenticated" },
    { available: false, reason: "env_unresolved" },
  ])("실제 limit_rejected가 아니면 막지 않는다 (%o)", async (availability) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [{ id: "codex-max", reason_label: null, resets_at: null, ...availability }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger,
      selectedPresetId: "codex-max",
    })).resolves.toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["non-2xx", () => jsonResponse({ secret_response: "do not log" }, 503)],
    ["malformed JSON", () => new Response("{", { status: 200 })],
    ["missing model_presets", () => jsonResponse({ presets: [] })],
    ["model_presets is not an array", () => jsonResponse({ model_presets: {} })],
    ["selected preset is missing", () => jsonResponse({ model_presets: [] })],
    ["selected preset is malformed", () => jsonResponse({
      model_presets: [{ id: "codex-max", available: "false", reason: "limit_rejected" }],
    })],
  ])("조회 응답 %s는 경고 한 번 뒤 fail-open", async (_case, makeResponse) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(makeResponse());
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger,
      selectedPresetId: "codex-max",
    })).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("do not log");
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("test-token");
  });

  it("orch가 없으면 조회 없이 경고 한 번 뒤 fail-open", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch: undefined,
      logger,
      selectedPresetId: "codex-max",
    })).resolves.toBeNull();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("요청 실패는 경고 한 번 뒤 fail-open하고 재시도하지 않는다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger,
      selectedPresetId: "codex-max",
    })).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("test-token");
  });

  it("2초 요청 제한을 넘기면 경고 한 번 뒤 fail-open하고 재시도하지 않는다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, options) =>
      new Promise((_resolve, reject) => {
        const signal = options?.signal;
        if (!signal) {
          reject(new Error("request signal missing"));
          return;
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger,
      selectedPresetId: "codex-max",
    })).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toMatchObject({ name: "TimeoutError" });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("selected preset이 없으면 조회와 경고를 생략한다", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPreset({
      nodeId: "node-one",
      orch,
      logger,
      selectedPresetId: undefined,
    })).resolves.toBeNull();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("preflightModelPresetFallbacks", () => {
  function availability(
    id: string,
    available: boolean,
    remainingPercent: number | null = null,
    reason: string | null = null,
  ) {
    return {
      id,
      available,
      reason,
      reason_label: reason === "limit_rejected" ? "5시간 한도 거부 중" : null,
      resets_at: reason === "limit_rejected" ? "2026-10-12T04:00:00.000Z" : null,
      weekly_headroom: remainingPercent === null
        ? null
        : { remaining_percent: remainingPercent },
    };
  }

  it("primary preset이 한도 아래면 첫 사용 가능한 fallback을 고른다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [
        availability("gemini-4-argon", false, null, "limit_rejected"),
        availability("claude-sigma", true, 50),
        availability("codex-6.1-quebec", true, 70),
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPresetFallbacks({
      nodeId: "node-one",
      orch,
      logger,
      initialPresetId: "gemini-4-argon",
      fallbackPresetIds: ["claude-sigma", "codex-6.1-quebec"],
    })).resolves.toEqual({ chosenPresetId: "claude-sigma", error: null });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("primary preset이 주간 잔여 한도 아래면 다음 fallback을 고른다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [
        availability("gemini-4-argon", true, 0.33),
        availability("claude-sigma", true, 40),
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(preflightModelPresetFallbacks({
      nodeId: "node-one",
      orch,
      logger: makeLogger(),
      initialPresetId: "gemini-4-argon",
      fallbackPresetIds: ["claude-sigma"],
    })).resolves.toEqual({ chosenPresetId: "claude-sigma", error: null });
  });

  it("primary preset을 쓸 수 있으면 그대로 유지한다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [
        availability("gemini-4-argon", true, 50),
        availability("claude-sigma", true, 60),
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(preflightModelPresetFallbacks({
      nodeId: "node-one",
      orch,
      logger: makeLogger(),
      initialPresetId: "gemini-4-argon",
      fallbackPresetIds: ["claude-sigma"],
    })).resolves.toEqual({ chosenPresetId: "gemini-4-argon", error: null });
  });

  it("고른 preset이 limit_rejected면 기존과 같은 형식의 오류를 돌려준다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [
        availability("claude-sigma", false, null, "limit_rejected"),
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(preflightModelPresetFallbacks({
      nodeId: "node one",
      orch,
      logger: makeLogger(),
      initialPresetId: "claude-sigma",
      fallbackPresetIds: ["unadvertised-preset"],
    })).resolves.toEqual({
      chosenPresetId: "claude-sigma",
      error: "Model preset 'claude-sigma' is unavailable on node node one: 5시간 한도 거부 중 (resets_at: 2026-10-12T04:00:00.000Z)",
    });
  });

  it("조회 실패는 경고 한 번 뒤 primary preset으로 fail-open한다", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ secret_response: "do not log" }, 503),
    );
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPresetFallbacks({
      nodeId: "node-one",
      orch,
      logger,
      initialPresetId: "gemini-4-argon",
      fallbackPresetIds: ["claude-sigma"],
    })).resolves.toEqual({ chosenPresetId: "gemini-4-argon", error: null });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("do not log");
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("test-token");
  });

  it("primary preset이 없으면 조회와 경고를 생략한다", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const logger = makeLogger();

    await expect(preflightModelPresetFallbacks({
      nodeId: "node-one",
      orch,
      logger,
      initialPresetId: undefined,
      fallbackPresetIds: ["claude-sigma"],
    })).resolves.toEqual({ chosenPresetId: undefined, error: null });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("꺼진 Antigravity가 주 모델이고 대체가 모두 쓸 수 없으면 거부하고, 대체가 쓸 수 있으면 대체를 고르며, 조회 실패면 통과시킨다", async () => {
    const isAntigravityPreset = (id: string) => id === "gemini-4-argon";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      model_presets: [availability("claude-sigma", false, null, "limit_rejected")],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const input = {
      nodeId: "node-one", orch, logger: makeLogger(), initialPresetId: "gemini-4-argon",
      fallbackPresetIds: ["claude-sigma"], isAntigravityPreset,
    };

    const rejected = await preflightModelPresetFallbacks(input);
    expect(rejected.chosenPresetId).toBe("gemini-4-argon");
    expect(rejected.error).toContain("gemini-4-argon");
    expect(rejected.error).toContain("Antigravity");

    fetchMock.mockResolvedValue(jsonResponse({ model_presets: [availability("claude-sigma", true, 50)] }));
    await expect(preflightModelPresetFallbacks(input)).resolves.toEqual({ chosenPresetId: "claude-sigma", error: null });

    fetchMock.mockRejectedValue(new Error("orch down"));
    await expect(preflightModelPresetFallbacks(input)).resolves.toEqual({ chosenPresetId: "gemini-4-argon", error: null });
  });
});
