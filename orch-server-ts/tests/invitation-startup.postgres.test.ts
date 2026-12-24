import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

async function boot(database: string, dashboard: string, mode: "on" | "off") {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/production_main.ts"],
    {
      cwd: new URL("../", import.meta.url),
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        DATABASE_URL: database,
        DASHBOARD_DIR: dashboard,
        ENVIRONMENT: "production",
        HOST: "127.0.0.1",
        PORT: "0",
        SYSTEM_TIMEZONE: "UTC",
        SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
        CORS_ALLOWED_ORIGINS: "https://dashboard.example.test",
        AUTH_BEARER_TOKEN: "test-service",
        SYSTEM_BEARER_TOKEN: "test-system",
        LEGACY_SERVICE_ACCESS: mode,
        SOUL_RUNNER_PROCESS_ENABLED: "false",
        JWT_SECRET: "test-only",
        DASHBOARD_ADMIN_PASSWORD: "test-only",
      },
    },
  );
  let log = "";
  const deadline = setTimeout(() => child.kill("SIGKILL"), 20000);
  child.stderr.on("data", (chunk) => {
    log += chunk;
  });
  child.stdout.on("data", (chunk) => {
    log += chunk;
    if (log.includes("soulstream-orch-server-ts listening at"))
      child.kill("SIGKILL");
  });
  try {
    const [code] = await once(child, "close");
    const listening = log.includes("soulstream-orch-server-ts listening at");
    if (!listening && code === null)
      throw new Error("Startup did not terminate: " + log);
    return { code, listening, log };
  } finally {
    clearTimeout(deadline);
  }
}

it("exits 1 before listening for legacy multi-user installs and listens for allowed installs", async () => {
  const db = await openIsolatedPostgres();
  const dashboard = await mkdtemp(join(tmpdir(), "invite-startup-"));
  try {
    await writeFile(
      join(dashboard, "build-info.json"),
      JSON.stringify({ build_id: "a".repeat(40) }),
    );
    await db.sql`CREATE TABLE schema_migrations (id text PRIMARY KEY)`;
    await db.sql`INSERT INTO users(email,is_admin) VALUES ('owner@local',true),('guest@example.org',false)`;
    async function resetCentralRuntimeConfig() {
      await db.sql`DELETE FROM system_settings WHERE setting_key = 'central_runtime_config'`;
    }
    async function refused() {
      await resetCentralRuntimeConfig();
      const result = await boot(db.url, dashboard, "on");
      expect(result.log).toContain("LEGACY_SERVICE_ACCESS=on is unsafe with 2");
      expect(result.log).toContain("Set legacy service access to off in runtime settings or use runtime-config:recover");
      expect(result.log).toContain("SYSTEM_BEARER_TOKEN");
      expect(result.listening).toBe(false);
      expect(result.code).toBe(1);
    }
    await refused();
    await resetCentralRuntimeConfig();
    const off = await boot(db.url, dashboard, "off");
    expect(off.listening, off.log).toBe(true);
    await db.sql`UPDATE users SET disabled=true WHERE email='guest@example.org'`;
    await resetCentralRuntimeConfig();
    const single = await boot(db.url, dashboard, "on");
    expect(single.listening, single.log).toBe(true);
    await db.sql`INSERT INTO invitations(email,created_by,token_hash)
      SELECT 'invite@example.org',id,'test-hash' FROM users WHERE email='owner@local'`;
    await refused();
  } finally {
    await rm(dashboard, { recursive: true, force: true });
    await db.cleanup();
  }
}, 120000);
