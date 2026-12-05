import { describe, expect, it, vi } from "vitest";
import pino from "pino";
import path from "node:path";

import type { AppServerJsonMessage, AppServerTransport } from "../../src/engine/codex_app_server/transport.js";
import { discoverAntigravityModels } from "../../src/model_discovery/antigravity.js";
import { discoverClaudeModels } from "../../src/model_discovery/claude.js";
import { discoverCodexModels } from "../../src/model_discovery/codex.js";
import { ModelDiscovery } from "../../src/model_discovery/discovery.js";
import { DiscoveredModelStore } from "../../src/model_discovery/store.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const signal = new AbortController().signal;

function model(name: string, hidden = false) {
  return { model: name, displayName: `Label ${name}`, hidden,
    supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }, { reasoningEffort: "high", description: "" }],
    defaultReasoningEffort: "high" };
}

function fakeAppServer(account: () => unknown) {
  const methods: string[] = [];
  let closed = 0;
  const createTransport = (): AppServerTransport => {
    let deliver: (message: AppServerJsonMessage) => void = () => {};
    return {
      async send(message) {
        const { id, method, params } = message as { id: number; method: string; params: { cursor?: string } };
        methods.push(method);
        const result = method === "initialize" ? {}
          : method === "account/read" ? { account: account(), requiresOpenaiAuth: true }
          : params.cursor === "page-2" ? { data: [model("model-c")], nextCursor: null }
          : { data: [model("model-a"), model("model-hidden", true)], nextCursor: "page-2" };
        queueMicrotask(() => deliver({ id, result }));
      },
      onMessage(handler) { deliver = handler; return () => {}; },
      onError: () => () => {},
      onClose: () => () => {},
      async close() { closed += 1; },
    };
  };
  return { createTransport, methods, closed: () => closed };
}

describe("backend model lookups", () => {
  it("reads Claude models without sending any message and closes the query", async () => {
    const sent: unknown[] = [];
    let drained: Promise<void> = Promise.resolve();
    const close = vi.fn();
    const query = vi.fn(({ prompt }: { prompt: AsyncIterable<unknown> }) => {
      drained = (async () => { for await (const message of prompt) sent.push(message); })();
      return {
        supportedModels: async () => [{ value: "model-a", resolvedModel: "model-a-1", displayName: "Model A",
          description: "", supportedEffortLevels: ["low", "high"] as ("low" | "high")[] }],
        close,
      };
    });

    await expect(discoverClaudeModels({ query, options: {}, signal })).resolves.toEqual([
      { backend: "claude", model: "model-a", aliases: ["model-a-1"], label: "Model A", supported_efforts: ["low", "high"] },
    ]);
    await drained;
    expect(sent).toEqual([]);
    expect(close).toHaveBeenCalled();
  });

  it("joins both Codex pages without hidden rows and closes the app-server", async () => {
    const server = fakeAppServer(() => ({ type: "apiKey" }));
    const models = await discoverCodexModels({ createTransport: server.createTransport, signal });
    expect(models).toEqual(["model-a", "model-c"].map((name) => ({
      backend: "codex", model: name, label: `Label ${name}`, supported_efforts: ["low", "high"], default_effort: "high",
    })));
    expect(server.closed()).toBe(1);
  });

  it("does not list Codex models without a login and keeps the previous list", async () => {
    let account: unknown = { type: "chatgpt" };
    const server = fakeAppServer(() => account);
    const logger = pino({ level: "silent" });
    const store = new DiscoveredModelStore(path.join(makeTempDirSync("model-discovery-codex-"), "discovered.json"), logger);
    const discovery = new ModelDiscovery({
      store, logger,
      sources: { codex: (abort) => discoverCodexModels({ createTransport: server.createTransport, signal: abort }) },
    });
    await discovery.refresh();
    account = null;
    server.methods.length = 0;
    await discovery.refresh();
    expect(server.methods).toEqual(["initialize", "account/read"]);
    expect(store.models().map((found) => found.model)).toEqual(["model-a", "model-c"]);
    expect(server.closed()).toBe(2);
  });

  it("groups Antigravity effort variants into one model", async () => {
    const output = "Fetching models...\nmodel-x-low\tModel X (Low)\nmodel-x-high\tModel X (High)\nmodel-y\tModel Y (Beta)\n";
    await expect(discoverAntigravityModels({ run: async () => output, signal })).resolves.toEqual([
      { backend: "antigravity", model: "model-x", label: "Model X", supported_efforts: ["low", "high"] },
      { backend: "antigravity", model: "model-y", label: "Model Y (Beta)" },
    ]);
  });
});
