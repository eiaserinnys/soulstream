import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";

import { McpConfigService } from "../../src/mcp_config_service.js";
import { resolveModelPresetEnv } from "../../src/model_preset_env.js";
import { fullManagementSecrets } from "../../src/runner/runner_process_isolation.js";
import { buildRestrictedSessionEnv } from "../../src/runner/session_env.js";
import { createEngineFactory } from "../../src/runtime/engine_factory.js";
import { sampleModelCatalog } from "../helpers/model_catalog.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("../../src/engine/antigravity/adapter.js", () => ({ AntigravityEngineAdapter: capture }));
vi.mock("../../src/engine/claude_adapter.js", () => ({ ClaudeEngineAdapter: capture }));
vi.mock("../../src/engine/codex_app_server/index.js", () => ({ CodexAppServerEngineAdapter: capture }));

const key = "service-instruction-test-key";
const hostEnv = { ATOM_INSTRUCTION_KEY: key, PATH: "/usr/bin" };

it.each(["claude", "codex", "antigravity"] as const)("excludes the service key from full %s launch inputs", (backend) => {
  const directory = makeTempDirSync("atom-instruction-key-isolation-");
  try {
    writeFileSync(join(directory, "mcp-registry.yaml"), `
servers:
  - id: atom
    type: streamable_http
    url: https://atom.example.test/mcp
    headers:
      x-api-key: agent-atom-key
`);
    writeFileSync(join(directory, "mcp-profiles.yaml"), `
profiles:
  - id: test
    mcp_servers: [atom]
`);
    const service = new McpConfigService({
      agentsConfigPath: join(directory, "agents.yaml"), processEnv: hostEnv,
    });
    const factory = createEngineFactory({
      env: {
        CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 30_000,
        CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 120_000,
        CODEX_DETACHED_RESULT_RETENTION_MS: 1_800_000,
        CLAUDE_SESSION_RUNTIME_V2_ENABLED: false,
        CLAUDE_ACCOUNT_POOL_ENABLED: false,
        CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 300_000,
        CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 16,
        MCP_INTERNAL_PORT: 4206,
        MCP_PATH: "/mcp",
      },
      logger: pino({ level: "silent" }),
      codexProcessEnv: hostEnv,
      antigravityProcessEnv: hostEnv,
      buildClaudeProcessEnv: () => hostEnv,
      mcpConfigService: service,
      getModelCatalog: sampleModelCatalog,
    });
    factory({ id: "test", name: "Test", workspace_dir: directory, backend, mcp_profile: "test" }, backend, "session");
    const launch = capture.mock.lastCall?.[0];
    expect(launch.processEnv).toEqual({ PATH: "/usr/bin" });
    expect(launch.resolvedMcpServers).toEqual([
      expect.objectContaining({ name: "atom", headers: { "x-api-key": "agent-atom-key" } }),
    ]);
    expect(JSON.stringify(launch)).not.toContain(key);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([false, true])("strips the service key and rejects copies in restricted sessions (nonAdmin=%s)", (nonAdmin) => {
  const input = {
    nonAdmin,
    baseEnv: hostEnv,
    sessionKeys: ["ATOM_INSTRUCTION_KEY"],
    restrictedCredential: "restricted-session",
    fullSecrets: fullManagementSecrets(hostEnv),
    wsl: false,
  };
  const env = buildRestrictedSessionEnv({ ...input, additions: { ATOM_INSTRUCTION_KEY: key } });
  expect(JSON.stringify(env)).not.toContain(key);
  expect(() => buildRestrictedSessionEnv({ ...input, additions: { OTHER_TOKEN: key } }))
    .toThrow(/OTHER_TOKEN/);
});

it("blocks references to the service key from profile and preset environment settings", () => {
  expect(() => resolveModelPresetEnv({ OTHER_TOKEN: "${ATOM_INSTRUCTION_KEY}" }, hostEnv)).toThrow(/missing environment variable/);
  expect(resolveModelPresetEnv({ ATOM_INSTRUCTION_KEY: key, PATH: "/usr/bin" }, hostEnv)).toEqual({ PATH: "/usr/bin" });
});
