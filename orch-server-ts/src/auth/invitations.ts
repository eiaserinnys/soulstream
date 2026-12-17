import { createHash, randomBytes } from "node:crypto";
import {
  postgresErrorCode,
  type LiveDbSqlResolver,
} from "../runtime/live_db_sql.js";
import { requirePasswordLoginDisabled } from "../settings/password_login_settings.js";

export function invitationHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function invitations(
  db: LiveDbSqlResolver,
  password: { enabled(): Promise<boolean> },
  legacy: () => Promise<boolean>,
) {
  async function guard(actor: string) {
    await requirePasswordLoginDisabled(password);
    if (await legacy()) throw new Error("LEGACY_SERVICE_ACCESS_ENABLED");
    const sql = await db.resolveSql();
    const [admin] =
      await sql`SELECT u.id FROM users u JOIN user_identities i ON i.user_id=u.id
      WHERE u.email=${actor} AND u.is_admin AND NOT u.disabled AND i.last_login_at IS NOT NULL
      AND i.provider IN ('oidc','ldap') LIMIT 1`;
    if (!admin) throw new Error("EXTERNAL_LOGIN_REQUIRED");
    return { sql, id: String(admin.id) };
  }
  return {
    async list() {
      const sql = await db.resolveSql();
      return {
        legacyServiceAccess: await legacy(),
        invitations: await sql`
        SELECT id,email,expires_at FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL
        AND expires_at>now() ORDER BY created_at DESC`,
      };
    },
    async create(actor: string, email: string) {
      const { sql, id } = await guard(actor);
      const token = randomBytes(32).toString("base64url");
      if (!sql.begin) throw new Error("Database transactions are required");
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
        const [created] =
          await tx`INSERT INTO invitations(email,created_by,token_hash)
          SELECT ${email},${id},${invitationHash(token)}
          WHERE NOT EXISTS (SELECT FROM users WHERE email=${email})
          AND NOT EXISTS (SELECT FROM user_email_aliases WHERE email=${email}) RETURNING id`;
        if (!created) throw new Error("EMAIL_IN_USE");
        await tx`UPDATE invitations SET revoked_at=now() WHERE email=${email} AND id<>${created.id}
          AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()`;
      });
      return { token };
    },
    async revoke(invitationId: string) {
      const sql = await db.resolveSql();
      await sql`UPDATE invitations SET revoked_at=now() WHERE id=${invitationId}
        AND accepted_at IS NULL AND revoked_at IS NULL`;
    },
    async accept(
      hash: string,
      provider: "oidc" | "ldap",
      issuer: string,
      subject: string,
      address: string | undefined,
      verified: boolean,
    ) {
      const email = address?.trim().toLowerCase();
      if (
        !verified ||
        !email ||
        !subject ||
        (await legacy()) ||
        (await password.enabled())
      )
        return null;
      const sql = await db.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      try {
        return await sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
          const [invite] =
            await tx`UPDATE invitations i SET accepted_at=now() FROM users admin
            WHERE i.created_by=admin.id AND i.token_hash=${hash} AND i.email=${email}
            AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()
            AND NOT EXISTS (SELECT FROM users WHERE email=${email})
            AND NOT EXISTS (SELECT FROM user_email_aliases WHERE email=${email})
            RETURNING admin.email AS actor`;
          if (!invite) return null;
          await tx`WITH account AS (INSERT INTO users(email,created_by) VALUES(${email},${invite.actor}) RETURNING id)
            INSERT INTO user_identities(user_id,provider,issuer,subject,email_at_link,email_verified,last_login_at)
            SELECT id,${provider},${issuer},${subject},${email},true,now() FROM account`;
          return email;
        });
      } catch (error) {
        if (postgresErrorCode(error) === "23505") return null;
        throw error;
      }
    },
  };
}
export type Invitations = ReturnType<typeof invitations>;
