import fs from "node:fs";
import path from "node:path";

import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchAtomMarkdownResult } from "../../src/context/atom_context.js";
import { readAtomRule } from "../../src/context/atom_rules.js";
import { McpConfigService } from "../../src/mcp_config_service.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const silentLogger = pino({ level: "silent" });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("McpConfigService.resolveAtomApiKey", () => {
  it("reads a literal atom header from mcp-registry.yaml without ATOM_API_KEY", async () => {
    const dir = makeTempDirSync("atom-api-key-local-");
    try {
      fs.writeFileSync(path.join(dir, "mcp-registry.yaml"), [
        "servers:",
        "  - id: atom",
        "    type: streamable_http",
        "    url: http://127.0.0.1:4200/mcp",
        "    headers:",
        "      x-api-key: local-atom-key",
        "",
      ].join("\n"));
      vi.stubEnv("ATOM_API_KEY", "stale-env-key");
      const service = new McpConfigService({ agentsConfigPath: path.join(dir, "agents.yaml") });

      await expect(service.resolveAtomApiKey()).resolves.toBe("local-atom-key");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves an env-reference header in local mode and returns empty when missing", async () => {
    const dir = makeTempDirSync("atom-api-key-local-env-");
    try {
      fs.writeFileSync(path.join(dir, "mcp-registry.yaml"), [
        "servers:",
        "  - id: atom",
        "    type: streamable_http",
        "    url: http://127.0.0.1:4200/mcp",
        "    headers:",
        "      x-api-key:",
        "        env: ATOM_LOCAL_HEADER",
        "",
      ].join("\n"));
      const withValue = new McpConfigService({
        agentsConfigPath: path.join(dir, "agents.yaml"),
        processEnv: { ATOM_LOCAL_HEADER: "registry-env-key" },
      });
      await expect(withValue.resolveAtomApiKey()).resolves.toBe("registry-env-key");

      const withoutValue = new McpConfigService({
        agentsConfigPath: path.join(dir, "agents.yaml"),
        processEnv: {},
      });
      await expect(withoutValue.resolveAtomApiKey()).resolves.toBe("");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("waits for the first central sync and reads the runtime snapshot header", async () => {
    const dir = makeTempDirSync("atom-api-key-central-");
    try {
      const marker = path.join(dir, "mcp-central-mode.json");
      fs.writeFileSync(marker, JSON.stringify({ central_mode: true, revision: 1 }));
      vi.stubEnv("ATOM_API_KEY", "stale-env-key");
      const service = new McpConfigService({
        agentsConfigPath: path.join(dir, "agents.yaml"),
        modePath: marker,
      });
      const runtime = {
        registry: {
          servers: [{
            id: "atom",
            type: "streamable_http",
            url: "http://127.0.0.1:4200/mcp",
            headers: { "x-api-key": "central-atom-key" },
          }],
        },
        profiles: { profiles: [] },
        agent_bindings: {},
      };
      const display = {
        registry: {
          servers: [{
            id: "atom",
            type: "streamable_http",
            url: "http://127.0.0.1:4200/mcp",
            headers: { "x-api-key": "{{secret:srv-atom-hdr-x-api-key}}" },
          }],
        },
        profiles: { profiles: [] },
        agent_bindings: {},
      };

      const pending = service.resolveAtomApiKey();
      await service.applyCentralSync({ revision: 2, runtime, display });

      await expect(pending).resolves.toBe("central-atom-key");

      await service.applyCentralSync({
        revision: 3,
        runtime: {
          registry: {
            servers: [{
              id: "atom",
              type: "streamable_http",
              url: "http://127.0.0.1:4200/mcp",
              headers: {},
            }],
          },
          profiles: { profiles: [] },
          agent_bindings: {},
        },
        display,
      });
      await expect(service.resolveAtomApiKey()).resolves.toBe("");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("atom context and rule requests use the resolved API key", () => {
  it("sends the resolved x-api-key header without ATOM_API_KEY and resolves once per readAtomRule", async () => {
    vi.stubEnv("ATOM_API_KEY", "stale-env-key");
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      requests.push({ url: url.toString(), headers: init?.headers as Record<string, string> });
      if (url.pathname === "/api/tree/outline") {
        return new Response(JSON.stringify({
          canonical_node_id: "root-node",
          nodes: [{ id: "node-1", children: [] }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ markdown: "# compiled" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const resolveApiKey = vi.fn(async () => "db-atom-key");
    const config = { enabled: true, serverUrl: "https://atom.test", resolveApiKey };

    const compiled = await fetchAtomMarkdownResult(
      config,
      { nodeId: "node-1", depth: 0, titlesOnly: false },
      silentLogger,
    );

    expect(compiled).toEqual({ status: "ok", markdown: "# compiled" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers["x-api-key"]).toBe("db-atom-key");

    requests.length = 0;
    resolveApiKey.mockClear();
    const markdown = await readAtomRule(
      { ...config, ruleRootIds: ["root-node"] },
      "node-1",
      silentLogger,
    );

    expect(markdown).toBe("# compiled");
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.headers["x-api-key"]))
      .toEqual(["db-atom-key", "db-atom-key"]);
    expect(resolveApiKey).toHaveBeenCalledTimes(1);
  });
});
