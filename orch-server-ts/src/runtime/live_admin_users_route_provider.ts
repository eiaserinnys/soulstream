import type { HomeProvisioner } from "../folders/homes.js";
import { findPersonKey, type PersonKeyReference } from "../atom/atom_person_keys.js";
import { createAtomAdminClient } from "../atom/atom_admin_client.js";
import { beginHandover, endHandover, retryAtomHandovers, withAtomAccess } from "../atom/atom_handover.js";
import { recordChange } from "../audit/audit_writer.js";
import { replaceAssignments, saveWithContradictionCheck } from "../admin/role_routes.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import {
  AdminUsersRouteError,
  type AdminDashboardUser,
  type AdminUsersRouteProvider,
} from "../admin/admin_users_routes.js";
import type {
  DashboardUserRepository,
} from "./live_dashboard_access_provider.js";
import { postgresErrorCode, type LiveDbSqlResolver, type LivePostgresSql } from "./live_db_sql.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { TransactionSql } from "postgres";
import {
  readSessionReviewPolicy,
  updateSessionReviewPolicy,
} from "../system/session_review_policy.js";
import { anyStringOrNull, normalizeEmailOrEmpty } from "../http/input_helpers.js";

export type LiveAdminUsersRepository = DashboardUserRepository & Pick<
  AdminUsersRouteProvider,
  | "roleSql"
  | "listUsers"
  | "updateUser"
  | "deleteUser"
  | "canRemoveAdmin"
  | "getSessionReviewPolicy"
  | "updateSessionReviewPolicy"
>;

export type CreateLiveAdminUsersRepositoryOptions = {
  readonly syncMainPasName?: (id: string) => Promise<void>;
  readonly provisionHome?: HomeProvisioner;
  readonly atomConfig?: import("./live_provider_dependencies.js").LiveConfigProviderBoundary["getConfig"];
  readonly sqlResolver: LiveDbSqlResolver;
};

export type CreateLiveAdminUsersRouteProviderOptions = {
  readonly checkEnable?: (email: string) => Promise<void>;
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
    async updateUser(email, update) {
      if (update.roleIds !== undefined) throw new AdminUsersRouteError("ROLE_EDITS_UNAVAILABLE", "Role edits are unavailable", 503);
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
      await deleteAccount(await options.sqlResolver.resolveSql() as unknown as SqlClient, email);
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
    async updateUser(email, update, actor, agentOwnerAccessChange) {
      if (update.disabled === false && (await options.repository.findUserByEmail(email))?.disabled) {
        await options.checkEnable?.(normalizeEmailOrEmpty(email));
      }
      return agentOwnerAccessChange
        ? options.repository.updateUser(email, update, actor, agentOwnerAccessChange)
        : options.repository.updateUser(email, update, actor);
    },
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
    const rows = await (await options.sqlResolver.resolveSql())`SELECT id, disabled, slack_id FROM users WHERE email = ${normalizeEmailOrEmpty(email)}`;
    return rows[0] ? { id: String(rows[0].id), slackId: anyStringOrNull(rows[0].slack_id), disabled: rows[0].disabled === true } : null;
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
    async deleteUser(email, actor) {
      const sql = await options.sqlResolver.resolveSql() as unknown as SqlClient;
      const user = await state(email);
      if (!user) throw userNotFoundError();
      await withAtomAccess(user.id, async () => {
        let attemptedTurnOff = false;
        try {
          await sql.begin(async tx => {
            const [key] = await tx<PersonKeyReference[]>`SELECT atom_key_id,atom_agent_id,atom_person_id,admin_off_at,server_url
              FROM atom_person_keys WHERE user_id=${user.id}
              AND (atom_key_id IS NOT NULL OR turned_off_at IS NULL)`;
            const [admin] = actor ? await tx`SELECT id FROM users WHERE email = ${actor}` : [];
            const id = await deleteAccount(tx, email);
            if (id !== user.id) throw userNotFoundError();
            await revokeAccount(tx, id);
            let reason: string | undefined;
            if (key) {
              const config = await options.atomConfig?.();
              const url = String(config?.atom_server_url ?? "").trim().replace(/\/+$/, "");
              const [connection] = await tx`SELECT admin_key FROM atom_connection WHERE server_url=${url} FOR SHARE`;
              if (!config?.atom_enabled || !connection || url !== key.server_url) {
                reason = "Atom key may remain active: " + (key.atom_key_id ?? key.atom_agent_id);
              } else {
                try {
                  const client = createAtomAdminClient(url, async () => connection.admin_key);
                  const remote = findPersonKey(await client.keys(), key);
                  if (remote?.is_active) {
                    attemptedTurnOff = true;
                    await client.turnOffKey(remote.id);
                  }
                } catch {
                  throw new AdminUsersRouteError("ATOM_KEY_UNAVAILABLE", "Could not turn off the Atom key. Try again.", 503);
                }
              }
            }
            await recordChange(tx, {
              action: "user.delete", channel: actor ? "web" : "system", reason,
              userId: admin ? String(admin.id) : undefined, subjectUserId: id,
            });
          });
        } catch (error) {
          // A failed remote response can still mean the key was turned off.
          // Leave pending creates discoverable by name and owner on retry.
          if (attemptedTurnOff) {
            await sql`UPDATE atom_person_keys SET turned_off_at=COALESCE(turned_off_at,now()),updated_at=now()
              WHERE user_id=${user.id} AND atom_key_id IS NOT NULL`;
          }
          throw error;
        }
      });
    },
    async updateUser(email, update, actor, agentOwnerAccessChange) {
      const sql = await options.sqlResolver.resolveSql() as unknown as SqlClient;
      const roleIds = update.roleIds;
      async function save(tx: TransactionSql, actorId?: string) {
        const [previous] = await tx`
          SELECT id, is_admin, disabled FROM users WHERE email = ${normalizeEmailOrEmpty(email)} FOR UPDATE
        `;
        if (!previous) throw userNotFoundError();
        const disabling = update.disabled === true && previous.disabled !== true;
        const demoting = previous.is_admin === true && update.isAdmin !== undefined && update.isAdmin !== true;
        const changeSql = tx as unknown as LivePostgresSql;
        const before = disabling || demoting || (roleIds !== undefined && previous.is_admin !== true)
          ? await agentOwnerAccessChange?.snapshot(changeSql, String(previous.id), disabling)
          : undefined;
        const [row] = await tx`
          UPDATE users SET
            disabled = COALESCE(${update.disabled ?? null}, disabled),
            is_admin = COALESCE(${update.isAdmin === undefined ? null : update.isAdmin === true}, is_admin),
            slack_id = CASE WHEN ${update.slackId !== undefined} THEN ${update.slackId ?? null} ELSE slack_id END,
            display_name = CASE WHEN ${update.displayName !== undefined}
              THEN ${cleanDisplayName(update.displayName)} ELSE display_name END
          WHERE id = ${previous.id}
          RETURNING *
        `;
        if (!row) throw userNotFoundError();
        if (disabling) await beginHandover(tx, String(row.id), actor);
        if (previous.disabled && !row.disabled) await endHandover(tx, String(row.id));
        if (row.disabled) await revokeAccount(tx, String(row.id));
        else if (previous.is_admin && !row.is_admin) {
          await tx`
            DELETE FROM oauth_entities
            WHERE kind IN ('AccessToken', 'RefreshToken', 'AuthorizationCode', 'Grant')
              AND payload->>'accountId' = ${String(row.id)}
              AND payload->>'clientId' IN (SELECT client_id FROM oidc_clients)
          `;
        }
        if (previous.disabled !== row.disabled || previous.is_admin !== row.is_admin) {
          const [admin] = actor ? await tx`SELECT id FROM users WHERE email = ${actor}` : [];
          const event = { channel: "web" as const, userId: admin ? String(admin.id) : undefined, subjectUserId: String(row.id) };
          if (previous.disabled !== row.disabled) {
            await recordChange(tx, { ...event, action: row.disabled ? "user.disable" : "user.enable" });
          }
          if (previous.is_admin !== row.is_admin) {
            await recordChange(tx, { ...event, action: "role.assign" });
          }
        }
        if (roleIds !== undefined) {
          await replaceAssignments(tx as unknown as LivePostgresSql, "user", String(row.id), roleIds);
          await recordChange(tx, {
            action: "role.assign", channel: "web", userId: actorId, itemKind: "user", itemId: String(row.id),
          });
        }
        const user = { ...adminUserFromRow(row), slackId: anyStringOrNull(row.slack_id), disabled: row.disabled === true };
        const change = before && await agentOwnerAccessChange?.compare(changeSql, before, disabling ? user : undefined);
        return { user, change, accessChanged: previous.disabled !== row.disabled };
      }
      const { user, change, accessChanged } = await sql.begin(async tx => {
        if (roleIds === undefined) return save(tx);
        const [admin] = actor ? await tx`SELECT id FROM users WHERE email = ${actor}` : [];
        if (!admin) throw new Error("Audit actor is unavailable");
        const actorId = String(admin.id);
        return saveWithContradictionCheck(tx as unknown as LivePostgresSql, actorId, update.confirmContradictions,
          () => save(tx, actorId));
      });
      if (update.displayName !== undefined && user.id) await options.syncMainPasName?.(user.id);
      if (!user.disabled && (accessChanged || update.displayName !== undefined)) await options.provisionHome?.(user.email);
      if (accessChanged) {
        void retryAtomHandovers(sql, options.atomConfig, user.id)
          .catch(() => console.warn("Could not process Atom handover"));
      }
      if (change) await agentOwnerAccessChange?.apply(sql as unknown as LivePostgresSql, change);
      return user;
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

async function deleteAccount(sql: SqlClient | import("postgres").TransactionSql<any>, email: string) {
  try {
    const rows = await sql`
      DELETE FROM users
      WHERE email = ${normalizeEmailOrEmpty(email)}
      RETURNING email, id
    `;
    if (rows[0] === undefined) throw userNotFoundError();
    return String(rows[0].id);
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
}

async function revokeAccount(tx: import("postgres").TransactionSql<any>, id: string) {
  await tx`
    DELETE FROM oauth_entities WHERE
      (kind IN ('AccessToken', 'RefreshToken', 'AuthorizationCode', 'Grant', 'Session')
        AND payload->>'accountId' = ${id})
      OR (kind = 'Interaction' AND ${id} IN (
        payload#>>'{session,accountId}', payload#>>'{lastSubmission,login,accountId}',
        payload#>>'{result,login,accountId}'
      ))
  `;
}
