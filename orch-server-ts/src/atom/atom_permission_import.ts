import { createHash } from "node:crypto";
import { recordChange } from "../audit/audit_writer.js";
import { saveWithContradictionCheck } from "../admin/role_routes.js";
import type { createAtomAdminClient } from "./atom_admin_client.js";
import { evaluateFolders, levels, type Folder, type Grant as FolderGrant, type Level, readFolderGrants, stopsFolderInheritance } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

type Client = ReturnType<typeof createAtomAdminClient>;
type Person = Awaited<ReturnType<Client["people"]>>[number];
type Grant = Awaited<ReturnType<Client["grants"]>>[number];

export function classifyAtomManualGrants(
  issuer: string,
  people: Person[],
  grants: Grant[],
  enabledUserIds: ReadonlySet<string>,
  mappedBranchIds: ReadonlySet<string>,
) {
  const peopleById = new Map(people.map(person => [person.id, person]));
  return grants.filter(grant => grant.source === "manual").map(grant => {
    if (grant.group_id) return { grant, reason: "group" } as const;
    if (grant.key_id) return { grant, reason: "key" } as const;
    if (grant.everyone) return { grant, reason: "everyone" } as const;
    if (grant.level === "none") return { grant, reason: "none" } as const;

    const person = grant.user_id ? peopleById.get(grant.user_id) : undefined;
    if (!person) return { grant, reason: "unlinked" } as const;
    if (!person.is_active) return { grant, reason: "inactive" } as const;
    if (person.role === "admin") return { grant, reason: "admin" } as const;
    if (person.access_scope === "all") return { grant, reason: "whole_tree" } as const;
    if (!mappedBranchIds.has(grant.node_id)) return { grant, reason: "unmapped" } as const;

    const users = new Set(person.identities
      .filter(link => link.confirmed && link.issuer === issuer && enabledUserIds.has(link.subject))
      .map(link => link.subject));
    if (users.size !== 1) return { grant, reason: "unlinked" } as const;

    const [userId] = users;
    const level = grant.level === "write" && person.role === "editor" ? "edit" : "view";
    return { grant, userId: userId!, level } as const;
  });
}

export type ImportFolder = Folder & { name: string; cards: number; sessions: number };

export function planFolderImport(
  userId: string,
  folders: ImportFolder[],
  existing: FolderGrant[],
  requested: ReadonlyMap<string, Level>,
  excluded: ReadonlySet<string>,
  atomClosed: ReadonlySet<string>,
  roleId?: string,
) {
  const before = evaluateFolders(userId, folders, existing);
  const personalGrants = existing.filter(entry => entry.role_id === roleId);
  const personalBefore = evaluateFolders(userId, folders, personalGrants);
  const original = new Map(personalGrants.map(entry => [entry.resource_id, entry]));
  const root = original.get(null);
  const initial = root && root.effect !== "deny" ? root.level : "none";
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const computed = new Map<string, { proposed: Level; written: Level }>();
  const entries = new Map<string, Level>();
  const changes: (ImportFolder & { before: Level; after: Level })[] = [];
  const closed: (ImportFolder & { reason: "soulstream_deny" | "atom_none" })[] = [];

  function visit(folder: ImportFolder): { proposed: Level; written: Level } {
    const prior = computed.get(folder.id);
    if (prior) return prior;
    const parent = folder.parent_folder_id ? byId.get(folder.parent_folder_id) : undefined;
    const parentLevels: { proposed: Level; written: Level } = stopsFolderInheritance(folder)
      ? { proposed: "none", written: "none" }
      : parent ? visit(parent) : { proposed: "none", written: initial };
    const inherited = parentLevels.written;
    const starting = before.explain(folder.id);
    const proposed = requested.get(folder.id) ?? parentLevels.proposed;
    const denied = starting.denyingEntries.length > 0;
    const blocked = denied || atomClosed.has(folder.id);
    const imported = excluded.has(folder.id) || blocked ? "none" : proposed;

    const explicit = original.get(folder.id);
    const currentImport = explicit && explicit.effect !== "deny" ? explicit.level : inherited;
    const improvesAccess = levels.indexOf(imported) > levels.indexOf(starting.level);
    const personal = personalBefore.explain(folder.id);
    // Preserve the selected role's own contribution when the preview shows no gain.
    // Inheriting a newly imported grant here could outlast a shared role's access.
    // The owner's built-in manage is not a contribution from this role.
    const roleLevel = personal.nearestEntries[0]?.level ?? "none";
    const effectiveImport = personal.denyingEntries.length ? currentImport : improvesAccess ? imported : roleLevel;
    if (effectiveImport !== currentImport) entries.set(folder.id, effectiveImport);

    if (improvesAccess) {
      changes.push({ ...folder, before: starting.level, after: imported });
    }
    if (blocked && starting.level === "none") {
      closed.push({ ...folder, reason: denied ? "soulstream_deny" : "atom_none" });
    }
    const result = { proposed: atomClosed.has(folder.id) ? "none" as const : proposed, written: effectiveImport };
    computed.set(folder.id, result);
    return result;
  }

  for (const folder of folders) visit(folder);
  return { entries, changes, closed };
}

export async function readAtomImportPlan(
  sql: LivePostgresSql,
  issuer: string,
  people: Person[],
  grants: Grant[],
  ancestors: ReadonlyMap<string, readonly string[]>,
  exclusions: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const mappings = await sql<{ branch_id: string; folder_id: string }[]>`
    SELECT atom_node_id AS branch_id, folder_id FROM atom_branch_mappings ORDER BY atom_node_id`;
  const folderByBranch = new Map(mappings.map(row => [row.branch_id, row.folder_id]));
  const folders = await sql<ImportFolder[]>`
    SELECT f.id, f.parent_folder_id, f.kind, f.home_user_id, f.name,
      (SELECT count(*)::integer FROM cards c WHERE c.folder_id = f.id) AS cards,
      (SELECT count(*)::integer FROM sessions s WHERE s.folder_id = f.id) AS sessions
    FROM folders f ORDER BY f.id`;
  const users = await sql<{ id: string; email: string; is_admin: boolean }[]>`
    SELECT id, email, is_admin FROM users WHERE NOT disabled ORDER BY id`;
  const eligible = classifyAtomManualGrants(issuer, people, grants,
    new Set(users.map(user => user.id)), new Set(folderByBranch.keys()));
  const retained: { grant: Grant; reason: string }[] = eligible.flatMap(row =>
    row.reason ? [{ grant: row.grant, reason: row.reason }] : []);
  const planned = [];

  for (const user of users) {
    const own = eligible.filter(row => row.reason === undefined && row.userId === user.id);
    if (!own.length) continue;
    if (user.is_admin) {
      retained.push(...own.map(({ grant }) => ({ grant, reason: "soulstream_admin" })));
      continue;
    }
    const requested = new Map<string, Level>();
    const atomClosed = new Set<string>();
    const sourcePeople = new Set(own.map(row => row.grant.user_id));
    for (const mapping of mappings) {
      const branch = [mapping.branch_id, ...(ancestors.get(mapping.branch_id) ?? []).slice().reverse()];
      const none = branch.findIndex(id => grants.some(grant =>
        grant.node_id === id && grant.source === "manual" && grant.level === "none" &&
        sourcePeople.has(grant.user_id)));
      const candidate = branch.findIndex(id => own.some(row => row.grant.node_id === id));
      if (none !== -1 && (candidate === -1 || none < candidate)) atomClosed.add(mapping.folder_id);
    }
    for (const row of own) {
      if (row.level === undefined) continue;
      const folderId = folderByBranch.get(row.grant.node_id)!;
      const prior = requested.get(folderId) ?? "none";
      if (levels.indexOf(row.level) > levels.indexOf(prior)) requested.set(folderId, row.level);
    }
    const selected = exclusions.get(user.id) ?? new Set<string>();
    const current = await readFolderGrants(sql, user.id);
    const [personal] = await sql<{ role_id: string }[]>`
      SELECT a.role_id FROM role_assignments a JOIN roles r ON r.id = a.role_id
      WHERE a.principal_kind = 'user' AND a.principal_id = ${user.id} AND r.system_key IS NULL
        AND NOT EXISTS (SELECT 1 FROM role_assignments b WHERE b.role_id = a.role_id
          AND (b.principal_kind <> 'user' OR b.principal_id <> a.principal_id))
      ORDER BY r.created_at, a.role_id LIMIT 1`;
    const plan = planFolderImport(user.id, folders, current, requested, selected, atomClosed, personal?.role_id);
    const offeredFolders = new Set<string>();
    const policy = evaluateFolders(user.id, folders, current);
    const handovers = [];
    for (const row of own) {
      if (row.level === undefined) continue;
      const folderId = folderByBranch.get(row.grant.node_id)!;
      const reason = atomClosed.has(folderId) ? "atom_none"
        : selected.has(folderId) ? "excluded" : policy.explain(folderId).denyingEntries.length
        ? "soulstream_deny" : undefined;
      if (reason) retained.push({ grant: row.grant, reason });
      else handovers.push(row.grant);
      if (!atomClosed.has(folderId)) offeredFolders.add(folderId);
    }
    const offers = folders.filter(folder => offeredFolders.has(folder.id));
    planned.push({
      userId: user.id, email: user.email, roleId: personal?.role_id, offers, changes: plan.changes,
      closed: plan.closed, entries: plan.entries, handovers,
    });
  }
  return { people: planned, retained };
}

export function adoptionRecord(grant: Grant) {
  return { id: grant.id, node_id: grant.node_id, subject: "user" as const,
    subject_id: grant.user_id!, level: grant.level };
}

type ImportPlan = Awaited<ReturnType<typeof readAtomImportPlan>>;

export function importPreview(version: number, plan: ImportPlan, source: unknown) {
  const people = plan.people.map(({ entries, handovers, roleId, ...person }) => person);
  const fingerprint = createHash("sha256").update(JSON.stringify({
    version, source, retained: plan.retained,
    people: plan.people.map(person => ({ ...person, entries: [...person.entries] })),
  })).digest("hex");
  return { version, fingerprint, people, retained: plan.retained,
    empty: plan.people.every(person => person.handovers.length === 0 && person.entries.size === 0) };
}

export async function saveAtomImport(tx: LivePostgresSql, actor: string, plan: ImportPlan) {
  await saveWithContradictionCheck(tx, actor, true, async () => {
    for (const person of plan.people) {
      if (person.entries.size) {
        const [role] = person.roleId ? [{ id: person.roleId }] : await tx<{ id: string }[]>`
          INSERT INTO roles(name) VALUES (${"Atom import · " + person.email}) RETURNING id`;
        if (!person.roleId) await tx`INSERT INTO role_assignments(role_id, principal_kind, principal_id)
          VALUES (${role!.id}, 'user', ${person.userId})`;
        for (const [folder, level] of person.entries) {
          await tx`INSERT INTO role_entries(role_id, resource_kind, resource_id, level)
            VALUES (${role!.id}, 'folder', ${folder}, ${level})
            ON CONFLICT (role_id, resource_id) WHERE resource_kind = 'folder'
            DO UPDATE SET level = EXCLUDED.level`;
        }
        await recordChange(tx, { action: person.roleId ? "role.edit" : "role.create", channel: "web",
          userId: actor, itemKind: "role", itemId: role!.id });
        if (!person.roleId) await recordChange(tx, { action: "role.assign", channel: "web",
          userId: actor, itemKind: "user", itemId: person.userId });
      }
      for (const grant of person.handovers) {
        const snapshot = adoptionRecord(grant);
        await tx`INSERT INTO atom_import_handovers(kind, atom_id, grant_snapshot)
          VALUES ('grant', ${grant.id}, jsonb_build_object('id', ${snapshot.id}::text, 'node_id', ${snapshot.node_id}::text, 'subject', ${snapshot.subject}::text, 'subject_id', ${snapshot.subject_id}::text, 'level', ${snapshot.level}::text))`;
      }
    }
  });
}
