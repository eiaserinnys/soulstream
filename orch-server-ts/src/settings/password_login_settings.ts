import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";

/** Read from PostgreSQL on each request so the shell recovery command takes effect immediately. */
export function createPasswordLoginSettings(resolver: LiveDbSqlResolver, passwordConfigured: () => Promise<boolean>) {
  async function enabled(): Promise<boolean> {
    const sql = await resolver.resolveSql();
    const rows = await sql`SELECT value FROM system_settings WHERE setting_key = 'password_login_enabled'`;
    if (!rows[0]) return await passwordConfigured();
    const value = rows[0].value;
    if (typeof value !== "object" || value === null || typeof (value as { enabled?: unknown }).enabled !== "boolean") throw new Error("Invalid password login setting");
    return (value as { enabled: boolean }).enabled && await passwordConfigured();
  }
  async function ldapAccess(actor:string) {
    const sql = await resolver.resolveSql();
    const rows = await sql`SELECT 1 FROM users u JOIN user_identities i ON i.user_id=u.id
      JOIN ldap_config l ON l.config->>'url'=i.issuer AND l.config->>'enabled'='true'
      WHERE u.email=${actor} AND u.disabled=false AND i.provider='ldap' AND i.last_login_at IS NOT NULL`;
    return rows.length > 0;
  }
  return {
    enabled,
    configured: passwordConfigured,
    async set(enabled: boolean, actorEmail: string): Promise<boolean> {
      const sql = await resolver.resolveSql();
      if (!enabled) {
        const eligible = await sql`SELECT 1 FROM users u JOIN user_identities i ON i.user_id = u.id
          JOIN oidc_providers p ON p.issuer = i.issuer AND p.enabled = TRUE
          WHERE u.email = ${actorEmail} AND u.disabled = FALSE AND i.provider = 'oidc'
            AND i.last_login_at IS NOT NULL LIMIT 1`;
        if (!eligible.length && !await ldapAccess(actorEmail)) return false;
      }
      await sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
        VALUES ('password_login_enabled', ${sql.json({ enabled })}, 1, NOW(), ${actorEmail})
        ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value,
          version = system_settings.version + 1, updated_at = NOW(), updated_by = EXCLUDED.updated_by`;
      return true;
    },
    async canChangeProvider(actorEmail: string, providerId: string): Promise<boolean> {
      if (await enabled()) return true;
      const sql = await resolver.resolveSql();
      const rows = await sql`SELECT p.id FROM users u JOIN user_identities i ON i.user_id = u.id
        JOIN oidc_providers p ON p.issuer = i.issuer AND p.enabled = TRUE
        WHERE u.email = ${actorEmail} AND u.disabled = FALSE AND i.provider = 'oidc'
          AND i.last_login_at IS NOT NULL`;
      return await ldapAccess(actorEmail) || !rows.some(row => String(row.id) === providerId) || rows.some(row => String(row.id) !== providerId);
    },
  };
}

export class PasswordLoginEnabledError extends Error {
  readonly code = "PASSWORD_LOGIN_ENABLED";
}

export async function requirePasswordLoginDisabled(settings: { enabled(): Promise<boolean> }): Promise<void> {
  if (await settings.enabled()) throw new PasswordLoginEnabledError("먼저 비밀번호 로그인을 꺼 주세요");
}
