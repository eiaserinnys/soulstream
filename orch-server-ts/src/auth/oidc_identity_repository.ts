import { recordChange } from "../audit/audit_writer.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";

/** Resolve an existing identity first; email is used only for the first link. */
export function createOidcIdentityRepository(sqlResolver: LiveDbSqlResolver) {
  return {
    async link(userId: string, issuer: string, subject: string, email: string | undefined, emailVerified = false): Promise<boolean> {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        INSERT INTO user_identities (user_id, provider, issuer, subject, email_at_link, email_verified, last_login_at)
        SELECT id, 'oidc', ${issuer}, ${subject}, ${email?.trim().toLowerCase() ?? null}, ${emailVerified && !!email}, NOW()
        FROM users WHERE id = ${userId} AND disabled = FALSE
        ON CONFLICT (provider, issuer, subject) DO UPDATE SET last_login_at = NOW(), email_at_link = EXCLUDED.email_at_link, email_verified = EXCLUDED.email_verified
        WHERE user_identities.user_id = EXCLUDED.user_id
        RETURNING user_id
      `;
      return rows.length > 0;
    },
    async login(issuer: string, subject: string, email: string | undefined, emailVerified: boolean): Promise<string | null> {
      const sql = await sqlResolver.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      return sql.begin(async tx => {
        const existing = await tx`
          UPDATE user_identities AS identity SET last_login_at = NOW(), email_at_link = ${email?.trim().toLowerCase() ?? null}, email_verified = ${emailVerified && !!email}
          FROM users AS account
          WHERE identity.provider = 'oidc' AND identity.issuer = ${issuer}
            AND identity.subject = ${subject} AND account.id = identity.user_id
            AND account.disabled = FALSE
          RETURNING account.email, account.id AS user_id
        `;
        if (existing[0]) {
          await recordChange(tx, { action: "auth.sign_in.oidc", channel: "web", userId: String(existing[0].user_id) }, "sign_in");
          return String(existing[0].email);
        }
        if (!emailVerified || !email) return null;
        const linked = await tx`
          INSERT INTO user_identities (user_id, provider, issuer, subject, email_at_link, email_verified, last_login_at)
          SELECT id, 'oidc', ${issuer}, ${subject}, email, TRUE, NOW()
          FROM users WHERE email = ${email.trim().toLowerCase()} AND disabled = FALSE
          ON CONFLICT (provider, issuer, subject) DO NOTHING
          RETURNING user_id
        `;
        if (!linked[0]) return null;
        await recordChange(tx, { action: "auth.sign_in.oidc", channel: "web", userId: String(linked[0].user_id) }, "sign_in");
        return email.trim().toLowerCase();
      });
    },
  };
}
