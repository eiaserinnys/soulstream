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
type Grant = { role_id: string; resource_id: string | null; level: Level };
type Folder = { id: string; parent_folder_id: string | null };
type Action = Exclude<Level, "none">;
type FolderAbility = MongoAbility<[Action, string]>;

export function evaluateFolders(
  userId: string,
  folders: Folder[],
  grants: Grant[],
) {
  const parents = new Map(folders.map((f) => [f.id, f.parent_folder_id]));
  const roles = new Map<string, Map<string | null, Level>>();
  for (const { role_id, resource_id, level } of grants) {
    const entries = roles.get(role_id) ?? new Map<string | null, Level>();
    entries.set(resource_id, level);
    roles.set(role_id, entries);
  }
  const builder = new AbilityBuilder<FolderAbility>(createMongoAbility);
  const visible: string[] = [];
  for (const id of [null, ...parents.keys()]) {
    let rank = 0;
    for (const entries of roles.values()) {
      let node = id;
      while (node !== null && !entries.has(node))
        node = parents.get(node) ?? null;
      rank = Math.max(rank, levels.indexOf(entries.get(node) ?? "none"));
    }
    if (!rank) continue;
    visible.push(id ?? "");
    builder.can(levels.slice(1, rank + 1) as Action[], "folder:" + (id ?? ""));
  }
  const ability = builder.build();
  return {
    userId,
    visible,
    allows: (id: string | null, action: Action) =>
      ability.can(action, "folder:" + (id ?? "")),
  };
}
export type FolderPolicy = ReturnType<typeof evaluateFolders>;

export async function readFolderPolicy(sql: Query, userId: string) {
  const grants = await sql<Grant[]>`
    SELECT e.role_id,e.resource_id,e.level FROM role_entries e
    WHERE e.role_id IN (
      SELECT role_id FROM role_assignments WHERE principal_kind='user' AND principal_id=${userId}
      UNION SELECT role_id FROM role_assignments a JOIN group_members g ON g.group_id=a.principal_id
        WHERE principal_kind='group' AND g.user_id=${userId}
    )`;
  return evaluateFolders(
    userId,
    await sql<Folder[]>`SELECT id,parent_folder_id FROM folders`,
    grants,
  );
}
