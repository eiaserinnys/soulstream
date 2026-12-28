import {
  AbilityBuilder,
  createMongoAbility,
  type MongoAbility,
} from "@casl/ability";
type Query = <T extends readonly Record<string, unknown>[]>(
  strings: TemplateStringsArray,
  ...values: unknown[]
) => T | Promise<T>;

export const levels = ["none", "view", "use", "edit", "manage"] as const;
export type Level = (typeof levels)[number];
export type Grant = { role_id: string; resource_id: string | null } & (
  | { effect?: "allow"; level: Level }
  | { effect: "deny"; level?: null }
);
type Explanation = {
  ownHome?: boolean;
  level: Level;
  decidingEntry: Grant | null;
  nearestEntries: Grant[];
  denyingEntries: Grant[];
};
export type Folder = { id: string; parent_folder_id: string | null; kind: "normal" | "knowledge" | "home" | "people_root"; home_user_id: string | null };
type Action = Exclude<Level, "none">;
type FolderAbility = MongoAbility<[Action, string]>;

export function isBuiltInFolder(kind: unknown) {
  return kind === "home" || kind === "people_root" || kind === "knowledge";
}

export function stopsFolderInheritance(folder: Folder) {
  if (folder.kind === "knowledge") return false; // Inherit top-level grants.
  return folder.kind === "home" || folder.kind === "people_root";
}

export function evaluateFolders(
  userId: string,
  folders: Folder[],
  grants: Grant[],
  profileHomeUsers?: readonly string[],
) {
  const nodes = new Map(folders.map(f => [f.id, f]));
  const roles = new Map<string, Map<string | null, Grant>>();
  for (const entry of grants) {
    const { role_id, resource_id } = entry;
    const entries = roles.get(role_id) ?? new Map<string | null, Grant>();
    entries.set(resource_id, entry);
    roles.set(role_id, entries);
  }
  const builder = new AbilityBuilder<FolderAbility>(createMongoAbility);
  const visible: string[] = [];
  const explanations = new Map<string | null, Explanation>();
  for (const id of [null, ...nodes.keys()]) {
    const path: (string | null)[] = [];
    let homeUser: string | null = null;
    for (let node = id; ; ) {
      path.push(node);
      if (node === null) break;
      const folder = nodes.get(node);
      if (folder && stopsFolderInheritance(folder)) {
        homeUser = folder.home_user_id;
        break;
      }
      node = folder?.parent_folder_id ?? null;
    }
    const ownHome = homeUser !== null && (profileHomeUsers?.includes(homeUser) ?? homeUser === userId);
    let deny: Grant | null = null;
    let best: Grant | null = null;
    let rank = 0;
    const nearestEntries: Grant[] = [];
    const denyingEntries: Grant[] = [];
    for (const entries of roles.values()) {
      let nearest: Grant | undefined;
      for (const node of path) {
        const entry = entries.get(node);
        nearest ??= entry;
        if (entry?.effect === "deny") {
          deny ??= entry;
          denyingEntries.push(entry);
          break;
        }
      }
      if (!nearest) continue;
      nearestEntries.push(nearest);
      if (nearest.effect === "deny") continue;
      const candidate = levels.indexOf(nearest.level);
      if (!best || candidate > rank) {
        best = nearest;
        rank = candidate;
      }
    }
    if (ownHome) rank = levels.indexOf("manage");
    else if (profileHomeUsers && homeUser !== null) {
      // A profile grant cannot open a home unrelated to this run.
      rank = 0;
      best = null;
    }
    explanations.set(id, {
      ...(ownHome && !deny ? {ownHome: true} : {}),
      level: deny ? "none" : levels[rank]!,
      decidingEntry: deny ?? (ownHome ? null : best),
      nearestEntries,
      denyingEntries,
    });
    if (deny || !rank) continue;
    visible.push(id ?? "");
    builder.can(levels.slice(1, rank + 1) as Action[], "folder:" + (id ?? ""));
  }
  const ability = builder.build();
  return {
    userId,
    visible,
    explain: (id: string | null): Explanation =>
      explanations.get(id) ?? { level: "none", decidingEntry: null, nearestEntries: [], denyingEntries: [] },
    allows: (id: string | null, action: Action) =>
      ability.can(action, "folder:" + (id ?? "")),
  };
}
export type FolderPolicy = ReturnType<typeof evaluateFolders>;

export async function readFolderGrants(sql: Query, userId: string) {
  return await sql<Grant[]>`
    SELECT e.role_id,e.resource_id,e.effect,e.level FROM role_entries e
    WHERE e.resource_kind IN ('folder', 'folder_root') AND e.role_id IN (
      SELECT role_id FROM role_assignments WHERE principal_kind='user' AND principal_id=${userId}
      UNION SELECT role_id FROM role_assignments a JOIN group_members g ON g.group_id=a.principal_id
        WHERE principal_kind='group' AND g.user_id=${userId}
    ) ORDER BY e.role_id`;
}

/** What a group's roles give by themselves, without its members' own roles. */
export async function readGroupFolderGrants(sql: Query, groupId: string) {
  return await sql<Grant[]>`
    SELECT e.role_id,e.resource_id,e.effect,e.level FROM role_entries e
    WHERE e.resource_kind IN ('folder', 'folder_root') AND e.role_id IN (
      SELECT role_id FROM role_assignments WHERE principal_kind='group' AND principal_id=${groupId}
    ) ORDER BY e.role_id`;
}

export async function readFolderPolicy(sql: Query, userId: string) {
  const grants = await readFolderGrants(sql, userId);
  return evaluateFolders(
    userId,
    await sql<Folder[]>`SELECT id,parent_folder_id, kind, home_user_id FROM folders`,
    grants,
  );
}
