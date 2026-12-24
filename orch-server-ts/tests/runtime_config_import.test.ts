import { describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { parseRuntimeConfigRecoveryArgs } from "../src/system/runtime_config_recovery.js";
import { runRuntimeConfigImport } from "../src/system/runtime_config_import.js";

const SKILL = "11111111-2222-4333-8444-555555555555";
const DOMAIN = "66666666-7777-4888-8999-aaaaaaaaaaaa";

function orchEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ENVIRONMENT: "production",
    HOST: "127.0.0.1",
    PORT: "5200",
    DATABASE_URL: "postgresql://soulstream:dbpass@127.0.0.1:5432/soulstream",
    AUTH_BEARER_TOKEN: "bearer-token-1",
    JWT_SECRET: "jwt-secret-1",
    SYSTEM_BEARER_TOKEN: "system-token-1",
    SOULSTREAM_PUBLIC_URL: "http://127.0.0.1:5200",
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1:5200,http://localhost:5200",
    LEGACY_SERVICE_ACCESS: "off",
    DEFAULT_EXECUTION_NODE_ID: "local",
    DEFAULT_PAS_AGENT_ID: "pas-agent",
    PERSISTENT_SESSION_BOOTSTRAP: "true",
    SOULSTREAM_INSTALL_LANGUAGE: "ko",
    DASHBOARD_DIR: "/home/soulstream/soulstream/unified-dashboard/dist",
    DASHBOARD_ADMIN_PASSWORD: "adminpass1",
    ATOM_ENABLED: "true",
    ATOM_SERVER_URL: "http://127.0.0.1:4200",
    ATOM_PUBLIC_URL: "http://127.0.0.1:4200",
    SKILL_CATALOG_NODE_ID: SKILL,
    DOMAIN_CATALOG_NODE_ID: DOMAIN,
    SYSTEM_TIMEZONE: "Asia/Seoul",
    ALLOWED_EMAIL: "first@example.com",
    ...overrides,
  };
}

function workerSeed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    nodeId: "local",
    workerDefaults: { mcpEnabled: true, mcpRequireAuth: true },
    atom: { enabled: true, serverUrl: "http://127.0.0.1:4200", ruleRootIds: [] },
    integrations: { hanielOrchUrl: null, hanielOrchToken: "" },
    nodeConfig: {
      soulstreamBackends: ["claude", "codex"],
      worktreeMcpEnabled: true,
      worktreeProjectsRoot: "/home/soulstream/workspace/.projects",
    },
    ...overrides,
  };
}

const noOverwrite = {
  publicUrl: false, atomPublicUrl: false, tailscale: false, backends: false, adminPassword: false,
};

const noDatabase = (() => {
  throw new Error("Validation must fail before touching the database.");
}) as unknown as SqlClient;

describe("runtime config import", () => {
  it("parses import options and keeps recovery options separate", () => {
    expect(parseRuntimeConfigRecoveryArgs(["--show"])).toMatchObject({ show: true, sets: [], importEnv: false });
    const parsed = parseRuntimeConfigRecoveryArgs([
      "--import-env", "--env-file", "orch.env", "--worker-seed-stdin",
      "--overwrite-public-url", "--overwrite-backends",
    ]);
    expect(parsed).toMatchObject({
      importEnv: true, envFile: "orch.env", workerSeedStdin: true, sets: [], show: false,
      overwrite: { publicUrl: true, atomPublicUrl: false, tailscale: false, backends: true, adminPassword: false },
    });
    expect(() => parseRuntimeConfigRecoveryArgs([
      "--import-env", "--env-file", "orch.env", "--worker-seed-stdin", "--admin-password-env-file", "atom.env",
    ])).toThrow(/Unknown argument/);
    expect(() => parseRuntimeConfigRecoveryArgs(["--import-env", "--env-file", "orch.env"])).toThrow(/worker-seed/);
    expect(() => parseRuntimeConfigRecoveryArgs(["--import-env", "--env-file", "orch.env", "--worker-seed-stdin", "--show"])).toThrow(/cannot be combined/);
    expect(() => parseRuntimeConfigRecoveryArgs(["--show", "--overwrite-tailscale"])).toThrow(/import-env/);
    expect(() => parseRuntimeConfigRecoveryArgs(["--import-env", "--env-file", "orch.env", "--worker-seed-stdin", "--worker-seed-file", "seed.json"])).toThrow(/one of/);
  });

  it("rejects invalid inputs before touching the database", async () => {
    await expect(runRuntimeConfigImport(noDatabase, {
      env: orchEnv({ TAILSCALE_AUTH_ENABLED: "true", TAILSCALE_ALLOWED_LOGIN: "" }),
      workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow();
    await expect(runRuntimeConfigImport(noDatabase, {
      env: orchEnv(), workerSeed: workerSeed({ nodeConfig: { worktreeCreateTimeoutMs: -1 } }), overwrite: noOverwrite,
    })).rejects.toThrow(/Worker seed payload is invalid/);
    await expect(runRuntimeConfigImport(noDatabase, {
      env: orchEnv(), workerSeed: workerSeed({ workerDefaults: { logLevel: "loud" } }), overwrite: noOverwrite,
    })).rejects.toThrow(/Worker seed payload is invalid/);
    await expect(runRuntimeConfigImport(noDatabase, {
      env: orchEnv({ SKILL_CATALOG_NODE_ID: "not-a-uuid" }), workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow(/SKILL_CATALOG_NODE_ID/);
    await expect(runRuntimeConfigImport(noDatabase, {
      env: orchEnv({ SYSTEM_TIMEZONE: "Not/AZone" }), workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow(/SYSTEM_TIMEZONE/);
    await expect(runRuntimeConfigImport(noDatabase, {
      env: orchEnv({ DASHBOARD_ADMIN_PASSWORD: "" }), workerSeed: workerSeed(),
      overwrite: { ...noOverwrite, adminPassword: true },
    })).rejects.toThrow(/DASHBOARD_ADMIN_PASSWORD must be configured/);
  });
});
