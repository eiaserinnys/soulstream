import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { runRuntimeConfigImport } from "../src/system/runtime_config_import.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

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

describe("runtime config env import", () => {
  let db: IsolatedPostgres;
  beforeAll(async () => { db = await openIsolatedPostgres(); }, 120000);
  afterAll(async () => { if (db) await db.cleanup(); }, 30000);

  async function reset() {
    await db.sql`DELETE FROM system_settings`;
  }
  async function setting(key: string): Promise<any | null> {
    const rows = await db.sql`SELECT value, updated_by, version FROM system_settings WHERE setting_key = ${key}`;
    return rows[0] ?? null;
  }

  it("seeds absent rows once, fills worker defaults and leaves unflagged values unchanged", async () => {
    await reset();
    const sql = db.sql as unknown as SqlClient;
    const first = await runRuntimeConfigImport(sql, { env: orchEnv(), workerSeed: workerSeed(), overwrite: noOverwrite });
    expect(first).toMatchObject({ centralSeeded: true, workerDefaultsFilled: true, nodeSeeded: true, updatedCentral: false, updatedBackends: false });
    expect(JSON.stringify(first)).not.toContain("adminpass1");
    expect(JSON.stringify(first)).not.toContain("bearer-token-1");

    const centralRow = await setting("central_runtime_config");
    expect(centralRow.updated_by).toBe("system:worker-env-seed");
    const central = centralRow.value;
    expect(central.authBoundary.soulstreamPublicUrl).toBe("http://127.0.0.1:5200");
    expect(central.authBoundary.dashboardAdminPassword).toBe("adminpass1");
    expect(central.authBoundary.allowedEmail).toBe("first@example.com");
    expect(central.workerDefaults.mcpEnabled).toBe(true);
    expect(central.workerDefaults.mcpRequireAuth).toBe(true);
    expect(central.atom.enabled).toBe(true);
    expect(central.orchestrator.dashboardDir).toBe("/home/soulstream/soulstream/unified-dashboard/dist");

    const node = (await setting("node_runtime_configs")).value.nodes.local;
    expect(node.soulstreamBackends).toEqual(["claude", "codex"]);
    expect(node.worktreeMcpEnabled).toBe(true);
    expect(node.worktreeProjectsRoot).toBe("/home/soulstream/workspace/.projects");
    expect((await setting("default_execution_node")).value).toEqual({ nodeId: "local" });
    expect((await setting("skill_catalogs")).value).toEqual({ skillCatalogNodeId: SKILL, domainCatalogNodeId: DOMAIN });
    expect((await setting("system_timezone")).value).toEqual({ timezone: "Asia/Seoul" });

    const second = await runRuntimeConfigImport(sql, {
      env: orchEnv({
        ALLOWED_EMAIL: "ignored@example.com",
        SOULSTREAM_PUBLIC_URL: "https://changed.example.com",
        CORS_ALLOWED_ORIGINS: "https://changed.example.com",
        DASHBOARD_ADMIN_PASSWORD: "changed-password",
      }),
      workerSeed: workerSeed({ nodeConfig: { soulstreamBackends: ["codex"] }, workerDefaults: { mcpEnabled: false } }),
      overwrite: noOverwrite,
    });
    expect(second).toMatchObject({ centralSeeded: false, workerDefaultsFilled: false, nodeSeeded: false, updatedCentral: false, updatedBackends: false });
    const unchanged = (await setting("central_runtime_config")).value;
    expect(unchanged.authBoundary.soulstreamPublicUrl).toBe("http://127.0.0.1:5200");
    expect(unchanged.authBoundary.allowedEmail).toBe("first@example.com");
    expect(unchanged.authBoundary.dashboardAdminPassword).toBe("adminpass1");
    expect(unchanged.workerDefaults.mcpEnabled).toBe(true);
    expect((await setting("node_runtime_configs")).value.nodes.local.soulstreamBackends).toEqual(["claude", "codex"]);
  });

  it("overwrites only the explicitly requested values", async () => {
    const sql = db.sql as unknown as SqlClient;
    const result = await runRuntimeConfigImport(sql, {
      env: orchEnv({
        TAILSCALE_AUTH_ENABLED: "true",
        TAILSCALE_ALLOWED_LOGIN: "owner@example.com",
        SOULSTREAM_PUBLIC_URL: "https://tail.example.com",
        CORS_ALLOWED_ORIGINS: "https://tail.example.com,http://127.0.0.1:5200",
        ATOM_PUBLIC_URL: "https://atom.example.com",
        ALLOWED_EMAIL: "still-ignored@example.com",
        DASHBOARD_ADMIN_PASSWORD: "newpassword123",
      }),
      workerSeed: workerSeed({ nodeConfig: { soulstreamBackends: ["codex"] } }),
      overwrite: { publicUrl: true, atomPublicUrl: true, tailscale: true, backends: true, adminPassword: true },
    });
    expect(result).toMatchObject({ centralSeeded: false, nodeSeeded: false, updatedCentral: true, updatedBackends: true });
    const central = (await setting("central_runtime_config")).value;
    expect(central.authBoundary.soulstreamPublicUrl).toBe("https://tail.example.com");
    expect(central.authBoundary.corsAllowedOrigins).toEqual(["https://tail.example.com", "http://127.0.0.1:5200"]);
    expect(central.authBoundary.tailscaleAuthEnabled).toBe(true);
    expect(central.authBoundary.tailscaleAllowedLogin).toBe("owner@example.com");
    expect(central.authBoundary.dashboardAdminPassword).toBe("newpassword123");
    expect(central.authBoundary.allowedEmail).toBe("first@example.com");
    expect(central.atom.publicUrl).toBe("https://atom.example.com");
    const node = (await setting("node_runtime_configs")).value.nodes.local;
    expect(node.soulstreamBackends).toEqual(["codex"]);
    expect(node.worktreeMcpEnabled).toBe(true);
    expect(node.worktreeProjectsRoot).toBe("/home/soulstream/workspace/.projects");
  });

  it("rejects invalid inputs before creating rows", async () => {
    await reset();
    const sql = db.sql as unknown as SqlClient;
    await expect(runRuntimeConfigImport(sql, {
      env: orchEnv({ TAILSCALE_AUTH_ENABLED: "true", TAILSCALE_ALLOWED_LOGIN: "" }),
      workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow();
    await expect(runRuntimeConfigImport(sql, {
      env: orchEnv(), workerSeed: workerSeed({ nodeConfig: { worktreeCreateTimeoutMs: -1 } }), overwrite: noOverwrite,
    })).rejects.toThrow(/Worker seed payload is invalid/);
    await expect(runRuntimeConfigImport(sql, {
      env: orchEnv(), workerSeed: workerSeed({ workerDefaults: { logLevel: "loud" } }), overwrite: noOverwrite,
    })).rejects.toThrow(/Worker seed payload is invalid/);
    await expect(runRuntimeConfigImport(sql, {
      env: orchEnv({ SKILL_CATALOG_NODE_ID: "not-a-uuid" }), workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow(/SKILL_CATALOG_NODE_ID/);
    await expect(runRuntimeConfigImport(sql, {
      env: orchEnv({ SYSTEM_TIMEZONE: "Not/AZone" }), workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow(/SYSTEM_TIMEZONE/);
    await expect(runRuntimeConfigImport(sql, {
      env: orchEnv({ DASHBOARD_ADMIN_PASSWORD: "" }), workerSeed: workerSeed(),
      overwrite: { ...noOverwrite, adminPassword: true },
    })).rejects.toThrow(/DASHBOARD_ADMIN_PASSWORD must be configured/);
    expect(await setting("central_runtime_config")).toBeNull();
    expect(await setting("node_runtime_configs")).toBeNull();
    expect(await setting("default_execution_node")).toBeNull();
  });

  it("fails the import when a settings class only warns about a write failure", async () => {
    await reset();
    const real = db.sql as any;
    const failing: any = (...args: any[]) => {
      const text = Array.isArray(args[0]) ? args[0].join("?") : "";
      if (text.includes("INSERT INTO system_settings") && args.includes("default_execution_node")) {
        return Promise.reject(new Error("simulated write failure"));
      }
      return real(...args);
    };
    failing.json = real.json.bind(real);
    failing.unsafe = real.unsafe?.bind(real);
    await expect(runRuntimeConfigImport(failing as SqlClient, {
      env: orchEnv({ SKILL_CATALOG_NODE_ID: "", DOMAIN_CATALOG_NODE_ID: "" }),
      workerSeed: workerSeed(), overwrite: noOverwrite,
    })).rejects.toThrow(/Failed to create default execution node setting/);
    expect(await setting("default_execution_node")).toBeNull();
  });

  it("switches login mode in both directions with tailscale values, addresses and admin password", async () => {
    await reset();
    const sql = db.sql as unknown as SqlClient;
    const tailscaleEnv = orchEnv({
      TAILSCALE_AUTH_ENABLED: "true",
      TAILSCALE_ALLOWED_LOGIN: "owner@example.com",
      SOULSTREAM_PUBLIC_URL: "https://node.tailnet.ts.net",
      CORS_ALLOWED_ORIGINS: "https://node.tailnet.ts.net,http://127.0.0.1:5200",
      ATOM_PUBLIC_URL: "https://node.tailnet.ts.net:8443",
    });
    delete tailscaleEnv.DASHBOARD_ADMIN_PASSWORD;
    await runRuntimeConfigImport(sql, { env: tailscaleEnv, workerSeed: workerSeed(), overwrite: noOverwrite });
    let central = (await setting("central_runtime_config")).value;
    expect(central.authBoundary.tailscaleAuthEnabled).toBe(true);
    expect(central.authBoundary.dashboardAdminPassword).toBe("");

    const passwordResult = await runRuntimeConfigImport(sql, {
      env: orchEnv({ DASHBOARD_ADMIN_PASSWORD: "newpassword123" }),
      workerSeed: workerSeed(),
      overwrite: { ...noOverwrite, tailscale: true, adminPassword: true },
    });
    expect(passwordResult).toMatchObject({ updatedCentral: true });
    central = (await setting("central_runtime_config")).value;
    expect(central.authBoundary).toMatchObject({
      tailscaleAuthEnabled: false,
      tailscaleAllowedLogin: "",
      soulstreamPublicUrl: "http://127.0.0.1:5200",
      corsAllowedOrigins: ["http://127.0.0.1:5200", "http://localhost:5200"],
      dashboardAdminPassword: "newpassword123",
    });
    expect(central.atom.publicUrl).toBe("http://127.0.0.1:4200");

    const tailscaleResult = await runRuntimeConfigImport(sql, {
      env: tailscaleEnv,
      workerSeed: workerSeed(),
      overwrite: { ...noOverwrite, tailscale: true, adminPassword: true },
    });
    expect(tailscaleResult).toMatchObject({ updatedCentral: true });
    central = (await setting("central_runtime_config")).value;
    expect(central.authBoundary).toMatchObject({
      tailscaleAuthEnabled: true,
      tailscaleAllowedLogin: "owner@example.com",
      soulstreamPublicUrl: "https://node.tailnet.ts.net",
      corsAllowedOrigins: ["https://node.tailnet.ts.net", "http://127.0.0.1:5200"],
      dashboardAdminPassword: "",
    });
    expect(central.atom.publicUrl).toBe("https://node.tailnet.ts.net:8443");
  });

  it("keeps the stored admin password when a tailscale overwrite does not change the login mode", async () => {
    await reset();
    const sql = db.sql as unknown as SqlClient;
    await runRuntimeConfigImport(sql, {
      env: orchEnv({
        TAILSCALE_AUTH_ENABLED: "true",
        TAILSCALE_ALLOWED_LOGIN: "owner@example.com",
        SOULSTREAM_PUBLIC_URL: "https://old.tailnet.ts.net",
        CORS_ALLOWED_ORIGINS: "https://old.tailnet.ts.net,http://127.0.0.1:5200",
        ATOM_PUBLIC_URL: "https://old.tailnet.ts.net:8443",
      }),
      workerSeed: workerSeed(),
      overwrite: noOverwrite,
    });
    const tailscaleEnv = orchEnv({
      TAILSCALE_AUTH_ENABLED: "true",
      TAILSCALE_ALLOWED_LOGIN: "new@example.com",
      SOULSTREAM_PUBLIC_URL: "https://new.tailnet.ts.net",
      CORS_ALLOWED_ORIGINS: "https://new.tailnet.ts.net,http://127.0.0.1:5200",
      ATOM_PUBLIC_URL: "https://new.tailnet.ts.net:8443",
    });
    delete tailscaleEnv.DASHBOARD_ADMIN_PASSWORD;
    const result = await runRuntimeConfigImport(sql, {
      env: tailscaleEnv,
      workerSeed: workerSeed(),
      overwrite: { ...noOverwrite, tailscale: true },
    });
    expect(result).toMatchObject({ updatedCentral: true });
    const central = (await setting("central_runtime_config")).value;
    expect(central.authBoundary).toMatchObject({
      tailscaleAuthEnabled: true,
      tailscaleAllowedLogin: "new@example.com",
      soulstreamPublicUrl: "https://new.tailnet.ts.net",
      dashboardAdminPassword: "adminpass1",
    });
    expect(central.atom.publicUrl).toBe("https://new.tailnet.ts.net:8443");
  });
});
