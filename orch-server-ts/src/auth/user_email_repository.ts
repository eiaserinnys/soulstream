import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";

export class EmailInUseError extends Error {}
export class EmailUnverifiedError extends Error {}
export class UserNotFoundError extends Error {}

/** Changes the canonical address and every email-keyed ownership reference together. */
export function createUserEmailRepository(resolver: LiveDbSqlResolver) {
  return {
    async rename(userId: string, newEmail: string, options: { requireVerified?: boolean } = {}): Promise<string> {
      const email = newEmail.trim().toLowerCase();
      const sql = await resolver.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      return await sql.begin(async tx => {
        // Serialize rename operations so an address cannot become both an alias and a user.
        await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
        const users = await tx`SELECT email FROM users WHERE id = ${userId} FOR UPDATE`;
        if (!users[0]) throw new UserNotFoundError();
        const oldEmail = String(users[0].email);
        if (options.requireVerified) {
          const verified = await tx`SELECT 1 FROM user_identities WHERE user_id = ${userId} AND provider = 'oidc' AND email_verified = TRUE AND lower(email_at_link) = ${email}`;
          if (!verified.length) throw new EmailUnverifiedError();
        }
        const occupied = await tx`SELECT email FROM users WHERE email = ${email} UNION ALL SELECT email FROM user_email_aliases WHERE email = ${email}`;
        if (occupied.length) throw new EmailInUseError();
        await tx`UPDATE users SET email = ${email} WHERE id = ${userId}`;
        await tx`UPDATE recurring_jobs SET owner_email = ${email} WHERE owner_email = ${oldEmail}`;
        await tx`UPDATE webhook_subscriptions SET owner_email = ${email} WHERE owner_email = ${oldEmail}`;
        await tx`UPDATE push_tokens SET user_email = ${email} WHERE user_email = ${oldEmail}`;
        await tx`UPDATE conversation_bindings SET account_id = ${email} WHERE account_id = ${oldEmail}`;
        await tx`UPDATE file_assets SET owner_key = ${email} WHERE owner_kind = 'user_email' AND owner_key = ${oldEmail}`;
        await tx`UPDATE folder_operations SET actor_user_id = ${email} WHERE actor_user_id = ${oldEmail}`;
        await tx`UPDATE oauth_entities SET payload = jsonb_set(payload, '{accountId}', to_jsonb(${email}::text)) WHERE payload->>'accountId' = ${oldEmail}`;
        await tx`UPDATE oauth_entities SET id = ${email}, payload = jsonb_set(payload, '{email}', to_jsonb(${email}::text)) WHERE kind = 'OAuthProfile' AND id = ${oldEmail}`;
        await tx`INSERT INTO user_email_aliases (email, user_id) VALUES (${oldEmail}, ${userId})`;
        return email;
      });
    },
    async resolveOwnerEmail(email: string): Promise<string | null> {
      const sql = await resolver.resolveSql();
      const rows = await sql`SELECT users.email FROM user_email_aliases JOIN users ON users.id = user_email_aliases.user_id WHERE user_email_aliases.email = ${email.trim().toLowerCase()}`;
      return rows[0] ? String(rows[0].email) : null;
    },
  };
}
