import { describe, expect, it, vi } from "vitest";
import { AntigravityEphemeralExecutionError, AntigravityEphemeralExecutor } from "../src/llm/antigravity_ephemeral_executor.js";
import { CodexEphemeralExecutor, NodeCodexExecProcess } from "../src/llm/codex_ephemeral_executor.js";

import {
  CodexEphemeralExecutionError,
  createApp,
  parseOrchServerConfig,
  type CodexExecGenerateRequest,
} from "../src/index.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "service-token",
});

describe("ephemeral LLM routes", () => {
  it.each(["codex", "antigravity"] as const)("returns 503 for %s authentication failure", async (backend) => {
    const codexProcess = new NodeCodexExecProcess();
    const generator = new CodexEphemeralExecutor({ codexPath: process.execPath, processPort: {
      execute: (invocation, prompt, timeout, signal) => codexProcess.execute({ ...invocation,
        args: ["-e", `console.log(JSON.stringify({type:"turn.failed",error:{message:"unexpected status 401 Unauthorized: Missing bearer or basic authentication in header"}})); process.exit(1)`],
      }, prompt, timeout, signal),
    } });
    const antigravityGenerator = new AntigravityEphemeralExecutor({ agyPath: "agy", processPort: {
      execute: async () => ({ stdout: JSON.stringify({ event: "result", result: {
        status: "ERROR", error: "authentication failed or timed out" } }),
        stderr: "Error: authentication required. Run 'agy' to log in, then retry.", exitCode: 1 }),
    } });
    const app = createApp({ config, ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null,
      generator, antigravityGenerator } });
    const response = await app.inject({ method: "POST", url: "/api/llm/ephemeral",
      headers: { authorization: "Bearer service-token" }, payload: { prompt: "hello", model: "test-model", backend } });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ detail: { error: { code: `${backend.toUpperCase()}_UNAVAILABLE` } } });
    await app.close();
  });
  it.each([undefined, "codex", "antigravity"] as const)("selects backend %s with the existing response contract", async (backend) => {
    const result = { content: '{"reply":"hello"}', model: "chosen", latencyMs: 12, attempts: 1,
      spawnDurationMs: 10, peakConcurrentSpawns: 1, usage: { input_tokens: 3, output_tokens: 2 } };
    const generate = vi.fn(async () => result);
    const antigravityGenerate = vi.fn(async () => result);
    const app = createApp({ config, ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null,
      generator: { generate }, antigravityGenerator: { generate: antigravityGenerate } } });
    const response = await app.inject({ method: "POST", url: "/api/llm/ephemeral",
      headers: { authorization: "Bearer service-token" },
      payload: { prompt: "hello", model: "gemini-4-argon", ...(backend ? { backend } : {}),
        output_schema: { type: "object" }, reasoning_effort: "high" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ content: result.content, model: result.model, latency_ms: 12, attempts: 1, usage: result.usage });
    expect(backend === "antigravity" ? antigravityGenerate : generate).toHaveBeenCalledWith({
      prompt: "hello", model: "gemini-4-argon", reasoningEffort: "high", outputSchema: { type: "object" },
      timeoutMs: 120_000, maxAttempts: 1, concurrencyLimit: 1,
    });
    expect(backend === "antigravity" ? generate : antigravityGenerate).not.toHaveBeenCalled();
    await app.close();
  });

  it.each(["minimal", "xhigh", "max"])("rejects unsupported Antigravity effort %s", async (effort) => {
    const generate = vi.fn();
    const app = createApp({ config, ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null, generator: { generate },
      antigravityGenerator: { generate } } });
    const response = await app.inject({ method: "POST", url: "/api/llm/ephemeral",
      headers: { authorization: "Bearer service-token" }, payload: {
        prompt: "hello", model: "gemini-4-argon", backend: "antigravity", reasoning_effort: effort,
      } });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ detail: { error: { code: "INVALID_EPHEMERAL_LLM_REQUEST" } } });
    expect(generate).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    ["ANTIGRAVITY_UNAVAILABLE", 503], ["ANTIGRAVITY_TIMEOUT", 504], ["ANTIGRAVITY_RATE_LIMITED", 429],
    ["ANTIGRAVITY_INVALID_OUTPUT", 502], ["ANTIGRAVITY_EXEC_FAILED", 502],
  ] as const)("maps %s to HTTP %s", async (code, status) => {
    const generate = vi.fn(async () => { throw new AntigravityEphemeralExecutionError(code, "quota original", {
      attempts: 1, latencyMs: 10, spawnDurationMs: 10, peakConcurrentSpawns: 1,
    }); });
    const app = createApp({ config, ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null, generator: { generate },
      antigravityGenerator: { generate } } });
    const response = await app.inject({ method: "POST", url: "/api/llm/ephemeral",
      headers: { authorization: "Bearer service-token" }, payload: { prompt: "hello", model: "gemini-4-argon", backend: "antigravity" } });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ detail: { error: { code, message: "quota original" } } });
    await app.close();
  });

  it("requires the configured service bearer token", async () => {
    const generate = vi.fn();
    const app = createApp({
      config,
      ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null, generator: { generate } },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/llm/ephemeral",
      payload: { prompt: "hello", model: "gpt-5.6-luna" },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      detail: { error: { code: "UNAUTHORIZED", message: "bearer token is missing" } },
    });
    expect(generate).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects invalid efforts, retry counts, and timeouts", async () => {
    const generate = vi.fn();
    const app = createApp({
      config,
      ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null, generator: { generate } },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/llm/ephemeral",
      headers: { authorization: "Bearer service-token" },
      payload: {
        prompt: "hello",
        model: "gpt-5.6-luna",
        reasoning_effort: "ultra",
        timeout_ms: 120_001,
        max_attempts: 0,
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      detail: { error: { code: "INVALID_EPHEMERAL_LLM_REQUEST" } },
    });
    expect(generate).not.toHaveBeenCalled();
    await app.close();
  });

  it.each(["xhigh", "max"] as const)(
    "passes %s through the complete request contract to the isolated external executor",
    async (reasoningEffort) => {
      const generate = vi.fn(async (_request: CodexExecGenerateRequest) => ({
        content: '{"translations":[]}',
        model: "gpt-6-luna",
        latencyMs: 321,
        attempts: 1,
        spawnDurationMs: 300,
        peakConcurrentSpawns: 1,
        usage: { input_tokens: 11, output_tokens: 7 },
      }));
      const app = createApp({
        config,
        ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null, generator: { generate } },
      });
      const outputSchema = {
        type: "object",
        properties: { translations: { type: "array" } },
        required: ["translations"],
      };

      const response = await app.inject({
        method: "POST",
        url: "/api/llm/ephemeral",
        headers: { authorization: "Bearer service-token" },
        payload: {
          prompt: "translate",
          model: "gpt-6-luna",
          reasoning_effort: reasoningEffort,
          output_schema: outputSchema,
          timeout_ms: 90_000,
          max_attempts: 2,
          purpose: "inbox_translation",
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        content: '{"translations":[]}',
        model: "gpt-6-luna",
        latency_ms: 321,
        attempts: 1,
        usage: { input_tokens: 11, output_tokens: 7 },
      });
      expect(generate).toHaveBeenCalledWith({
        prompt: "translate",
        model: "gpt-6-luna",
        reasoningEffort,
        outputSchema,
        timeoutMs: 90_000,
        maxAttempts: 2,
        concurrencyLimit: 1,
      });
      await app.close();
    },
  );

  it.each([
    ["CODEX_UNAVAILABLE", 503],
    ["CODEX_TIMEOUT", 504],
    ["CODEX_INVALID_OUTPUT", 502],
    ["CODEX_EXEC_FAILED", 502],
  ] as const)("maps %s to an explicit HTTP failure", async (code, statusCode) => {
    const generate = vi.fn(async () => {
      throw new CodexEphemeralExecutionError(code, "failed", {
        attempts: 1,
        latencyMs: 10,
        spawnDurationMs: 10,
        peakConcurrentSpawns: 1,
      });
    });
    const app = createApp({
      config,
      ephemeralLlmRoutes: { authBearerToken: "service-token", nodeCredentials: null, generator: { generate } },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/llm/ephemeral",
      headers: { authorization: "Bearer service-token" },
      payload: { prompt: "hello", model: "gpt-5.6-sol" },
    });

    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toEqual({
      detail: { error: { code, message: "failed" } },
    });
    await app.close();
  });
});
