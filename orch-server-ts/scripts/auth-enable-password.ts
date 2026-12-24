import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

import { getCentralRuntimeConfig } from "../src/system/runtime_config_store.js";

async function main(): Promise<void> {
  const envFile = process.env.SOULSTREAM_ENV_FILE ?? resolve(process.cwd(), "../.env.orch");
  const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
  const databaseUrl = process.env.DATABASE_URL ?? fileEnv.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    throw new Error("DATABASE_URL must be configured in the environment or .env.orch");
  }
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const central = await getCentralRuntimeConfig(sql);
    const password = central.config?.authBoundary.dashboardAdminPassword ?? "";
    if (password.trim().length === 0) {
      throw new Error("DASHBOARD_ADMIN_PASSWORD must be configured in central runtime config before enabling password login");
    }
    await sql`
      INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
      VALUES (${"password_login_enabled"}, ${sql.json({ enabled: true })}, 1, NOW(), ${"system:password-recovery"})
      ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value, version = system_settings.version + 1, updated_at = NOW(), updated_by = EXCLUDED.updated_by
    `;
    console.log("Password login enabled.");
  } finally {
    await sql.end();
  }
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
