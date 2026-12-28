import { multiUserState } from "../settings/multi_user.js";
import type { HomeProvisioner } from "../folders/homes.js";
import { recordChange } from "../audit/audit_writer.js";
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
  provision?: HomeProvisioner,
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
        membersAvailable: (await multiUserState(sql)).enabled &&
          (await sql`SELECT 1 FROM roles WHERE system_key='members'`).length > 0,
        legacyServiceAccess: await legacy(),
        invitations: await sql`
        SELECT id,email,expires_at,EXISTS (
          SELECT 1 FROM roles WHERE id=invitations.role_id AND system_key='members'
        ) AS members FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL
        AND expires_at>now() ORDER BY created_at DESC`,
      };
    },
    async create(actor: string, email: string, members = false) {
      const { sql, id } = await guard(actor);
      const token = randomBytes(32).toString("base64url");
      if (!sql.begin) throw new Error("Database transactions are required");
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
        const [role] = members && (await multiUserState(tx, true)).enabled
          ? await tx`SELECT id FROM roles WHERE system_key='members' FOR SHARE` : [];
        if (members && !role) throw new Error("MEMBERS_UNAVAILABLE");
        const [created] =
          await tx`INSERT INTO invitations(email,created_by,token_hash,role_id)
          SELECT ${email},${id},${invitationHash(token)},${role?.id ?? null}
          WHERE NOT EXISTS (SELECT FROM users WHERE email=${email})
          AND NOT EXISTS (SELECT FROM user_email_aliases WHERE email=${email}) RETURNING id`;
        if (!created) throw new Error("EMAIL_IN_USE");
        const revoked = await tx`UPDATE invitations SET revoked_at=now() WHERE email=${email} AND id<>${created.id}
          AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now() RETURNING id`;
        for (const row of revoked) {
          await recordChange(tx, { action: "invitation.revoke", channel: "web", userId: id, itemKind: "invitation", itemId: String(row.id) });
        }
        await recordChange(tx, { action: "invitation.create", channel: "web", userId: id, itemKind: "invitation", itemId: String(created.id) });
      });
      return { token };
    },
    async revoke(invitationId: string, actor?: string) {
      const sql = await db.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      await sql.begin(async (tx) => {
        const [user] = actor ? await tx`SELECT id FROM users WHERE email = ${actor}` : [];
        if (actor && !user) throw new Error("Audit actor is unavailable");
        const [row] = await tx`UPDATE invitations SET revoked_at=now() WHERE id=${invitationId}
          AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`;
        if (row) await recordChange(tx, { action: "invitation.revoke", channel: "web", userId: user ? String(user.id) : undefined, itemKind: "invitation", itemId: invitationId });
      });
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
        const accepted = await sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
          const [invite] =
            await tx`UPDATE invitations i SET accepted_at=now() FROM users admin
            WHERE i.created_by=admin.id AND NOT admin.disabled AND i.token_hash=${hash} AND i.email=${email}
            AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()
            AND NOT EXISTS (SELECT FROM users WHERE email=${email})
            AND NOT EXISTS (SELECT FROM user_email_aliases WHERE email=${email})
            RETURNING i.id, i.role_id, i.created_by, admin.email AS actor`;
          if (!invite) return null;
          const [identity] = await tx`WITH account AS (INSERT INTO users(email,created_by) VALUES(${email},${invite.actor}) RETURNING id)
            INSERT INTO user_identities(user_id,provider,issuer,subject,email_at_link,email_verified,last_login_at)
            SELECT id,${provider},${issuer},${subject},${email},true,now() FROM account RETURNING user_id`;
          if (!identity) throw new Error("Invitation identity was not created");
          if (invite.role_id) {
            const [assigned] = await tx`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
              SELECT id,'user',${identity.user_id} FROM roles
              WHERE id=${invite.role_id} AND system_key='members' RETURNING role_id`;
            if (assigned) await recordChange(tx, {
              action: "role.assign", channel: "web", userId: String(invite.created_by),
              itemKind: "user", itemId: String(identity.user_id),
            });
          }
          await recordChange(tx, { action: "invitation.accept", channel: "web", userId: String(identity.user_id), itemKind: "invitation", itemId: String(invite.id) });
          await recordChange(tx, { action: `auth.sign_in.${provider}`, channel: "web", userId: String(identity.user_id) }, "sign_in");
          return email;
        });
        if (accepted) await provision?.(accepted);
        return accepted;
      } catch (error) {
        if (postgresErrorCode(error) === "23505") return null;
        throw error;
      }
    },
  };
}
export type Invitations = ReturnType<typeof invitations>;
