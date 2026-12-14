import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";

export class EmailInUseError extends Error {}
export class UserNotFoundError extends Error {}

/** Changes the canonical address and every email-keyed ownership reference together. */
export function createUserEmailRepository(resolver: LiveDbSqlResolver) {
  return {
    async rename(userId: string, newEmail: string): Promise<string> {
      const email = newEmail.trim().toLowerCase();
      const sql = await resolver.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      return await sql.begin(async tx => {
        // Serialize rename operations so an address cannot become both an alias and a user.
        await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
        const users = await tx`SELECT email FROM users WHERE id = ${userId} FOR UPDATE`;
        if (!users[0]) throw new UserNotFoundError();
        const oldEmail = String(users[0].email);
        const occupied = await tx`SELECT email FROM users WHERE email = ${email} UNION ALL SELECT email FROM user_email_aliases WHERE email = ${email}`;
        if (occupied.length) throw new EmailInUseError();
        await tx`UPDATE users SET email = ${email} WHERE id = ${userId}`;
        await tx`UPDATE recurring_jobs SET owner_email = ${email} WHERE owner_email = ${oldEmail}`;
        await tx`UPDATE webhook_subscriptions SET owner_email = ${email} WHERE owner_email = ${oldEmail}`;
        await tx`UPDATE push_tokens SET user_email = ${email} WHERE user_email = ${oldEmail}`;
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
