import { readFolderPolicy } from "../board/folder_policy.js";
import {
  AdminUsersRouteError,
  type AdminDashboardUser,
  type AdminUsersRouteProvider,
} from "../admin/admin_users_routes.js";
import type {
  DashboardUserRepository,
} from "./live_dashboard_access_provider.js";
import { postgresErrorCode, type LiveDbSqlResolver } from "./live_db_sql.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import {
  readSessionReviewPolicy,
  updateSessionReviewPolicy,
} from "../system/session_review_policy.js";
import { anyStringOrNull, normalizeEmailOrEmpty } from "../http/input_helpers.js";

export type LiveAdminUsersRepository = DashboardUserRepository & Pick<
  AdminUsersRouteProvider,
  | "roleSql"
  | "listUsers"
  | "createUser"
  | "updateUser"
  | "deleteUser"
  | "canRemoveAdmin"
  | "getSessionReviewPolicy"
  | "updateSessionReviewPolicy"
>;

export type CreateLiveAdminUsersRepositoryOptions = {
  readonly sqlResolver: LiveDbSqlResolver;
};

export type CreateLiveAdminUsersRouteProviderOptions = {
  readonly repository: LiveAdminUsersRepository;
  readonly currentEmail: AdminUsersRouteProvider["currentEmail"];
  readonly isAdminEmail: AdminUsersRouteProvider["isAdminEmail"];
  readonly listFolders: AdminUsersRouteProvider["listFolders"];
  readonly broadcastAccessChange: AdminUsersRouteProvider["broadcastAccessChange"];
};

export function createLiveAdminUsersRepository(
  options: CreateLiveAdminUsersRepositoryOptions,
): LiveAdminUsersRepository {
  async function findAdminUser(email: string): Promise<AdminDashboardUser | null> {
    const normalizedEmail = normalizeEmailOrEmpty(email);
    if (!normalizedEmail) return null;
    const rows = await (await options.sqlResolver.resolveSql())`
      SELECT id, email, display_name, is_admin, created_at, created_by
      FROM users
      WHERE email = ${normalizedEmail}
      LIMIT 1
    `;
    return rows[0] === undefined ? null : adminUserFromRow(rows[0]);
  }

  return {
    roleSql: async()=>options.sqlResolver.resolveSql(),
    async findUserByEmail(email) {
      const user = await findAdminUser(email);
      if (!user?.id) return null;
      const policy = await readFolderPolicy(await options.sqlResolver.resolveSql(), user.id);
      return {id:user.id,email:user.email,isAdmin:user.isAdmin,policy,allowedFolderIds:policy.visible};
    },
    async listUsers() {
      const rows = await (await options.sqlResolver.resolveSql())`
        SELECT id, email, display_name, is_admin, created_at, created_by
        FROM users
        ORDER BY email
      `;
      return rows.map(adminUserFromRow);
    },
    async createUser(input) {
      try {
        const sql = await options.sqlResolver.resolveSql();
        if (!sql.begin) throw new Error("Database transactions are required");
        const rows = await sql.begin(async tx => {
          await tx`SELECT pg_advisory_xact_lock(hashtext('user_email_rename'))`;
          const aliases = await tx`SELECT email FROM user_email_aliases WHERE email = ${normalizeEmailOrEmpty(input.email)}`;
          if (aliases.length) throw new AdminUsersRouteError("USER_VALIDATION", "User already exists", 400);
          return await tx`
          INSERT INTO users (email, display_name, is_admin, created_by)
          VALUES (
            ${normalizeEmailOrEmpty(input.email)},
            ${cleanDisplayName(input.displayName)},
            ${input.isAdmin},
            ${normalizeEmailOrEmpty(input.createdBy)}
          )
          RETURNING id, email, display_name, is_admin, created_at, created_by
        `;
        });
        return requiredAdminUser(rows[0], "user create did not return a row");
      } catch (error) {
        if (postgresErrorCode(error) === "23505") {
          throw new AdminUsersRouteError(
            "USER_VALIDATION",
            "User already exists",
            400,
          );
        }
        throw error;
      }
    },
    async updateUser(email, update) {
      const existing = await findAdminUser(email);
      if (existing === null) throw userNotFoundError();
      const displayName = update.displayName === undefined
        ? existing.displayName
        : cleanDisplayName(update.displayName);
      const isAdmin = update.isAdmin === undefined
        ? existing.isAdmin
        : update.isAdmin === true;
      const rows = await (await options.sqlResolver.resolveSql())`
        UPDATE users
        SET display_name = ${displayName},
            is_admin = ${isAdmin}
        WHERE email = ${existing.email}
        RETURNING id, email, display_name, is_admin, created_at, created_by
      `;
      if (rows[0] === undefined) throw userNotFoundError();
      return adminUserFromRow(rows[0]);
    },
    async deleteUser(email) {
      try {
        const rows = await (await options.sqlResolver.resolveSql())`
          DELETE FROM users
          WHERE email = ${normalizeEmailOrEmpty(email)}
          RETURNING email
        `;
        if (rows[0] === undefined) throw userNotFoundError();
      } catch (error) {
        if (postgresErrorCode(error) === "23503") {
          throw new AdminUsersRouteError(
            "USER_IN_USE",
            "This user is still referenced by existing records. Disable the user instead.",
            409,
          );
        }
        throw error;
      }
    },
    async canRemoveAdmin(email) {
      const rows = await (await options.sqlResolver.resolveSql())`
        SELECT COUNT(*) AS count
        FROM users
        WHERE is_admin = TRUE AND email <> ${normalizeEmailOrEmpty(email)}
      `;
      return numberValue(rows[0]?.count) >= 1;
    },
    async getSessionReviewPolicy() {
      return await readSessionReviewPolicy(
        await options.sqlResolver.resolveSql() as unknown as SqlClient,
      );
    },
    async updateSessionReviewPolicy(input) {
      return await updateSessionReviewPolicy(
        await options.sqlResolver.resolveSql() as unknown as SqlClient,
        input,
      );
    },
  };
}

export function createLiveAdminUsersRouteProvider(
  options: CreateLiveAdminUsersRouteProviderOptions,
): AdminUsersRouteProvider {
  return {
    roleSql:options.repository.roleSql,
    currentEmail: options.currentEmail,
    isAdminEmail: options.isAdminEmail,
    listUsers: options.repository.listUsers,
    listFolders: options.listFolders,
    createUser: options.repository.createUser,
    updateUser: options.repository.updateUser,
    deleteUser: options.repository.deleteUser,
    canRemoveAdmin: options.repository.canRemoveAdmin,
    getSessionReviewPolicy: options.repository.getSessionReviewPolicy,
    updateSessionReviewPolicy: options.repository.updateSessionReviewPolicy,
    broadcastAccessChange: options.broadcastAccessChange,
  };
}

/** Extends the existing user repository with the identity fields introduced by migration 015. */
export function createIdentityAwareAdminUsersRepository(options: CreateLiveAdminUsersRepositoryOptions): LiveAdminUsersRepository {
  const base = createLiveAdminUsersRepository(options);
  const state = async (email: string) => {
    const rows = await (await options.sqlResolver.resolveSql())`SELECT id, disabled FROM users WHERE email = ${normalizeEmailOrEmpty(email)}`;
    return rows[0] ? { id: String(rows[0].id), disabled: rows[0].disabled === true } : null;
  };
  const withState = async <T extends { email: string }>(user: T): Promise<T & { id: string; disabled: boolean }> => {
    const identity = await state(user.email);
    if (!identity) throw userNotFoundError();
    return { ...user, ...identity };
  };
  return {
    ...base,
    async findUserByEmail(email) {
      const user = await base.findUserByEmail(email);
      return user ? await withState(user) : null;
    },
    async listUsers() { return await Promise.all((await base.listUsers()).map(withState)); },
    async createUser(input) { return await withState(await base.createUser(input)); },
    async updateUser(email, update) {
      const { disabled, ...other } = update;
      const user = await base.updateUser(email, other);
      if (disabled !== undefined) {
        await (await options.sqlResolver.resolveSql())`UPDATE users SET disabled = ${disabled} WHERE email = ${normalizeEmailOrEmpty(email)}`;
      }
      return await withState(user);
    },
    async canRemoveAdmin(email) {
      const rows = await (await options.sqlResolver.resolveSql())`SELECT COUNT(*) AS count FROM users WHERE is_admin = TRUE AND disabled = FALSE AND email <> ${normalizeEmailOrEmpty(email)}`;
      return numberValue(rows[0]?.count) >= 1;
    },
  };
}

function adminUserFromRow(row: Record<string, unknown>): AdminDashboardUser {
  return {
    email: normalizeEmailOrEmpty(row.email),
    displayName: anyStringOrNull(row.display_name ?? row.displayName),
    isAdmin: row.is_admin === true || row.isAdmin === true,
    id: String(row.id),
    createdAt: timestampString(row.created_at ?? row.createdAt),
    createdBy: anyStringOrNull(row.created_by ?? row.createdBy),
  };
}


function requiredAdminUser(
  row: Record<string, unknown> | undefined,
  message: string,
): AdminDashboardUser {
  if (row === undefined) throw new Error(message);
  return adminUserFromRow(row);
}

function cleanDisplayName(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}


function timestampString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (value !== null && typeof value === "object" && "toISOString" in value) {
    const method = (value as { toISOString?: unknown }).toISOString;
    if (typeof method === "function") return String(method.call(value));
  }
  if (typeof value === "string" && value.length > 0) return value;
  throw new Error("users.created_at must be a timestamp");
}

function numberValue(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function userNotFoundError(): AdminUsersRouteError {
  return new AdminUsersRouteError("USER_NOT_FOUND", "User not found", 404);
}
