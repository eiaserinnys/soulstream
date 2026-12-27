import {
  UserPreferencesForeignKeyViolationError,
  type UserPreferencesRecord,
} from "../user/user_preferences_routes.js";
import type { UserBackgroundRepository } from "../user/user_background_routes.js";
import { postgresErrorCode, type LiveDbSqlResolver } from "./live_db_sql.js";

export type CreateLiveUserPreferencesRepositoryOptions = {
  readonly sqlResolver: LiveDbSqlResolver;
};

export function createLiveUserPreferencesRepository(
  options: CreateLiveUserPreferencesRepositoryOptions,
): UserBackgroundRepository {
  return {
    async get(email) {
      const rows = await (await options.sqlResolver.resolveSql())`
        SELECT email, prefs, background_blob, background_mime, updated_at
        FROM user_preferences
        WHERE email = ${email}
      `;
      return (rows[0] as UserPreferencesRecord | undefined) ?? null;
    },
    async patchNotifications(email, patch) {
      try {
        const sql = await options.sqlResolver.resolveSql();
        const rows = await sql`
          INSERT INTO user_preferences (email, prefs, updated_at)
          VALUES (${email}, jsonb_build_object('notifications', ${sql.json(patch)}::jsonb), NOW())
          ON CONFLICT (email) DO UPDATE SET
            prefs = user_preferences.prefs || jsonb_build_object(
              'notifications',
              COALESCE(user_preferences.prefs->'notifications', '{}'::jsonb)
                || (EXCLUDED.prefs->'notifications')
                || jsonb_build_object(
                  'categories',
                  COALESCE(user_preferences.prefs->'notifications'->'categories', '{}'::jsonb)
                    || COALESCE(EXCLUDED.prefs->'notifications'->'categories', '{}'::jsonb)
                )
            ),
            updated_at = NOW()
          RETURNING email, prefs, background_blob, background_mime, updated_at
        `;
        const row = rows[0] as UserPreferencesRecord | undefined;
        if (!row) throw new Error("notification preferences upsert did not return a row");
        return row;
      } catch (error) {
        if (postgresErrorCode(error) === "23503") {
          throw new UserPreferencesForeignKeyViolationError(errorMessage(error));
        }
        throw error;
      }
    },
    async put(email, prefs, putOptions) {
      try {
        const sql = await options.sqlResolver.resolveSql();
        const clearBackground = putOptions.clearBackground;
        const rows = await sql`
          INSERT INTO user_preferences (email, prefs, background_blob, background_mime, updated_at)
          VALUES (${email}, ${sql.json(prefs)}::jsonb, NULL, NULL, NOW())
          ON CONFLICT (email) DO UPDATE SET
            prefs = CASE WHEN user_preferences.prefs->'notifications' IS NULL THEN EXCLUDED.prefs
              ELSE EXCLUDED.prefs || jsonb_build_object('notifications', user_preferences.prefs->'notifications') END,
            background_blob = CASE
              WHEN ${clearBackground} THEN NULL
              ELSE user_preferences.background_blob
            END,
            background_mime = CASE
              WHEN ${clearBackground} THEN NULL
              ELSE user_preferences.background_mime
            END,
            updated_at = NOW()
          RETURNING email, prefs, background_blob, background_mime, updated_at
        `;
        const row = rows[0] as UserPreferencesRecord | undefined;
        if (row === undefined) {
          throw new Error("user preferences upsert did not return a row");
        }
        return row;
      } catch (error) {
        if (postgresErrorCode(error) === "23503") {
          throw new UserPreferencesForeignKeyViolationError(errorMessage(error));
        }
        throw error;
      }
    },
    async putBackground(email, prefs, input) {
      try {
        const sql = await options.sqlResolver.resolveSql();
        const rows = await sql`
          INSERT INTO user_preferences (email, prefs, background_blob, background_mime, updated_at)
          VALUES (${email}, ${sql.json(prefs)}::jsonb, ${input.blob}, ${input.mime}, NOW())
          ON CONFLICT (email) DO UPDATE SET
            prefs = CASE WHEN user_preferences.prefs->'notifications' IS NULL THEN EXCLUDED.prefs
              ELSE EXCLUDED.prefs || jsonb_build_object('notifications', user_preferences.prefs->'notifications') END,
            background_blob = EXCLUDED.background_blob,
            background_mime = EXCLUDED.background_mime,
            updated_at = NOW()
          RETURNING email, prefs, background_blob, background_mime, updated_at
        `;
        const row = rows[0] as UserPreferencesRecord | undefined;
        if (row === undefined) {
          throw new Error("user background upsert did not return a row");
        }
        return row;
      } catch (error) {
        if (postgresErrorCode(error) === "23503") {
          throw new UserPreferencesForeignKeyViolationError(errorMessage(error));
        }
        throw error;
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "user preferences foreign key violation";
}
