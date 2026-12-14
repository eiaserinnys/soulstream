import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import postgres from "postgres";

const envFile = process.env.SOULSTREAM_ENV_FILE ?? resolve(process.cwd(), "../.env.orch");
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
if (!(process.env.DASHBOARD_ADMIN_PASSWORD ?? fileEnv.DASHBOARD_ADMIN_PASSWORD)) throw new Error("DASHBOARD_ADMIN_PASSWORD must be configured before enabling password login");
const databaseUrl = process.env.DATABASE_URL ?? fileEnv.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required in the environment or .env.orch");
const sql = postgres(databaseUrl, { max: 1 });
try {
  await sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
    VALUES ('password_login_enabled', ${sql.json({ enabled: true })}, 1, NOW(), 'system:password-recovery')
    ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value,
      version = system_settings.version + 1, updated_at = NOW(), updated_by = EXCLUDED.updated_by`;
  console.log("Password login enabled.");
} finally {
  await sql.end();
}
