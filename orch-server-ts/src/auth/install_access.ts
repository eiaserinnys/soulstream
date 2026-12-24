import { RuntimeConfigRuleError } from "../system/runtime_config_issue.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { createPasswordLoginSettings } from "../settings/password_login_settings.js";

export function installAccess(
  resolver: LiveDbSqlResolver,
  passwordConfigured: () => Promise<boolean>,
) {
  const password = createPasswordLoginSettings(resolver, passwordConfigured);
  async function count(enabling: string | null = null) {
    const enabled = await password.enabled();
    const sql = await resolver.resolveSql();
    const [row] = await sql`
      SELECT (SELECT count(*) FROM users u
        WHERE (NOT u.disabled OR u.email = ${enabling})
          AND (u.email <> 'owner@local' OR ${enabled} OR EXISTS (
            SELECT 1 FROM user_identities i WHERE i.user_id = u.id AND i.provider IN ('oidc','ldap')
          ))) + (SELECT count(*) FROM invitations
            WHERE revoked_at IS NULL AND accepted_at IS NULL AND expires_at > now()) AS people`;
    return Number(row?.people);
  }
  return {
    count,
    async checkEnable(email: string, legacy: boolean) {
      if (legacy && (await count(email)) > 1)
        throw new Error("LEGACY_SERVICE_ACCESS_ENABLED");
    },
    single: async () => (await count()) <= 1,
    async checkStartup() {
      const people = await count();
      if (people > 1)
        throw new RuntimeConfigRuleError(
          { field: "authBoundary.legacyServiceAccess", code: "unsafe" },
          `LEGACY_SERVICE_ACCESS=on is unsafe with ${people} active users and pending invitations. Set legacy service access to off in runtime settings or use runtime-config:recover, point system callers at SYSTEM_BEARER_TOKEN and restart the orchestrator.`,
        );
    },
  };
}
