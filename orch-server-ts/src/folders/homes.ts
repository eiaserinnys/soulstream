import { guardMethods, type HandoverGate } from "../runtime/handover_gate.js";
import type { FolderProjectIdentityServiceConfig } from "./folder_project_identity_contracts.js";
import type { AuthJwtHelper } from "../auth/auth_routes.js";
import { randomUUID } from "node:crypto";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { multiUserState } from "../settings/multi_user.js";
import { type BuiltInFolder, SqlFolderProjectIdentityRepository } from "./folder_project_identity_repository.js";
import { FolderProjectIdentityService } from "./folder_project_identity_service.js";

export type HomeProvisioner = (email: string) => Promise<void>;
export type FolderSync = Pick<FolderProjectIdentityServiceConfig, "hydratePage" | "afterCommit" | "onCommitted" | "onPageUpdated">;

export function personName(displayName: unknown, email: string): string {
  return String(displayName ?? "").trim() || email.split("@")[0]!;
}

export async function ensureHome(sql: LivePostgresSql, email: string, sync: FolderSync, pageGate?: HandoverGate) {
  try {
    if (!(await multiUserState(sql)).enabled) return;
    const [person] = await sql`SELECT id, display_name FROM users WHERE email=${email} AND NOT disabled`;
    if (!person) return;
    try {
      const folder = await ensureFolder(sql, "Knowledge", { kind: "knowledge" }, null, sync, pageGate);
      // Only the transaction that inserts Members seeds its permissions.
      await sql`WITH enabled AS (
        SELECT 1 FROM system_settings WHERE setting_key='multi_user' AND value->'enabled'='true'::jsonb FOR SHARE
      ), created AS (
        INSERT INTO roles(name,system_key) SELECT 'Members','members' FROM enabled
        ON CONFLICT (system_key) DO NOTHING RETURNING id
      )
      INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
        SELECT id,'folder',${folder},'use' FROM created`;
    } catch {
      console.warn("Knowledge provisioning failed. Will retry at sign-in.");
    }
    const userId = String(person.id);
    const name = personName(person.display_name, email);
    const root = await ensureFolder(sql, "People", { kind: "people_root" }, null, sync, pageGate);
    await ensureFolder(sql, "Home: " + name, { kind: "home", userId }, root, sync, pageGate);
  } catch {
    console.warn("Home provisioning failed. Will retry at sign-in.");
  }
}

export type HomeHandover = { sync: FolderSync; gate?: HandoverGate };

export async function moveHome(sql: LivePostgresSql, sync: FolderSync, input: {
  id: string; version: number; from: string; to: string; actor: string; archive: boolean;
}) {
  const [existing] = await sql`SELECT id FROM folders WHERE home_user_id=${input.to} FOR SHARE`;
  let destination: string;
  if (existing) destination = String(existing.id);
  else {
    const [person] = await sql`SELECT display_name,email FROM users WHERE id=${input.to}`;
    if (!person) throw new Error("Missing home recipient");
    const root = await ensureFolder(sql, "People", { kind: "people_root" }, null, sync);
    destination = await ensureFolder(sql, "Home: " + personName(person.display_name, String(person.email)), { kind: "home", userId: input.to }, root, sync);
  }
  const repository = new SqlFolderProjectIdentityRepository(
    { resolveSql: async () => sql, close: async () => {} }, undefined, { from: input.from, destination },
  );
  const service = new FolderProjectIdentityService({ repository, ...sync });
  await service.mutateFromFolder({
    folderId: input.id, expectedVersion: input.version, idempotencyKey: randomUUID(),
    actor: { actorKind: "user", actorUserId: input.actor }, update: { parentFolderId: destination },
    ...(input.archive ? { archived: true } : {}),
  });
}

async function ensureFolder(
  sql: LivePostgresSql,
  base: string,
  builtin: BuiltInFolder,
  parentFolderId: string | null,
  sync: FolderSync,
  pageGate?: HandoverGate,
) {
  const repository = new SqlFolderProjectIdentityRepository(
    { resolveSql: async () => sql, close: async () => {} },
    builtin,
  );
  const userId = builtin.kind === "home" ? builtin.userId : null;
  const identity = new FolderProjectIdentityService({ repository, ...sync });
  const service = pageGate ? guardMethods(identity, pageGate, ["create", "mutateFromFolder"]) : identity;
  const actor = { actorKind: "system" as const };
  for (let attempt = 0; ; attempt++) {
    const [existing] = userId
      ? await sql`SELECT id, name, version FROM folders WHERE home_user_id=${userId}`
      : await sql`SELECT id, name, version FROM folders WHERE kind=${builtin.kind}`;
    if (existing && !userId) return String(existing.id);
    const id = existing ? String(existing.id) : randomUUID();
    let name = base;
    for (
      let i = 0;
      (await sql`SELECT 1 FROM pages WHERE title_key=lower(btrim(${name})) AND id<>${id}`).length;
      i++
    ) {
      name = base + " (" + (userId ?? id).slice(0, 8) + (i ? "-" + i : "") + ")";
    }
    if (existing?.name === name) return id;
    try {
      const common = { actor, idempotencyKey: randomUUID() };
      if (existing)
        await service.mutateFromFolder({
          ...common,
          folderId: id,
          expectedVersion: Number(existing.version),
          update: { name },
        });
      else await service.create({ ...common, reservedId: id, name, parentFolderId });
      return id;
    } catch (error) {
      if (attempt || (error as { code?: string }).code !== "23505") throw error;
    }
  }
}

// Dashboard, OIDC and directory sign-ins share the same issuer.
export function installHomeRetry(jwt: AuthJwtHelper, provision: HomeProvisioner) {
  const issueToken = jwt.issueToken.bind(jwt);
  jwt.issueToken = async (user) => {
    const token = await issueToken(user);
    await provision(user.email);
    return token;
  };
}
