import { z } from "zod";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export function terms(question: string) {
  const words = question.match(/[\p{L}\p{N}]+/gu)?.filter((word) => !/^(OR|AND|NOT)$/i.test(word));
  const distinct = new Map<string, string>();
  for (const word of words ?? []) {
    const key = word.toLowerCase();
    if (!distinct.has(key)) distinct.set(key, word);
  }
  return distinct.size >= 2 ? [...distinct.values()].join(" ") : null;
}

const matches = z
  .array(
    z.object({
      card_id: z.string().uuid(),
      node_id: z.string().uuid().nullable(),
      is_symlink: z.boolean(),
    }),
  )
  .max(10);

export function inScope(
  match: { node_id: string | null; is_symlink: boolean },
  root: string,
  ancestors: string[],
  mappings: Map<string, boolean>,
  skills: Set<string>,
) {
  if (!match.node_id || match.is_symlink) return false;
  const path = [...ancestors, match.node_id];
  if (!path.includes(root) || path.some((id) => skills.has(id))) return false;
  const nearest = path.reverse().find((id) => mappings.has(id));
  return !!nearest && mappings.get(nearest) === true;
}

export async function branchMappings(sql: LivePostgresSql) {
  const rows = await sql<{ atom_node_id: string; inside: boolean }[]>`
    WITH RECURSIVE knowledge(id) AS (
      SELECT id FROM folders WHERE kind='knowledge'
      UNION
      SELECT f.id FROM folders f JOIN knowledge k ON f.parent_folder_id=k.id
    )
    SELECT m.atom_node_id,k.id IS NOT NULL AS inside FROM atom_branch_mappings m
    LEFT JOIN knowledge k ON m.folder_id=k.id`;
  return new Map(rows.map((row) => [row.atom_node_id, row.inside]));
}

export async function scopedMatches(
  sql: LivePostgresSql,
  tree: Map<string, { ancestorIds: string[] }>,
  search: (root: string) => Promise<unknown>,
) {
  const mappings = await branchMappings(sql);
  const skills = new Set(
    (await sql<{ atom_node_id: string }[]>`SELECT atom_node_id FROM atom_skill_branches`).map(
      (row) => row.atom_node_id,
    ),
  );
  const ids = new Set<string>();
  let searched = false;
  let searchFailure: unknown;
  for (const [root, inside] of mappings) {
    if (!inside) continue;
    const branch = tree.get(root);
    if (!branch) throw new Error("Unknown branch");
    if ([...branch.ancestorIds, root].some((id) => skills.has(id))) continue;
    let results;
    try {
      results = await search(root);
    } catch (error) {
      searchFailure = error;
      continue;
    }
    const parsed = matches.parse(results);
    searched = true;
    for (const match of parsed) {
      if (!match.node_id || match.is_symlink) continue;
      const position = tree.get(match.node_id);
      if (!position) throw new Error("Unknown position");
      if (inScope(match, root, position.ancestorIds, mappings, skills)) ids.add(match.card_id);
    }
  }
  if (!searched && searchFailure !== undefined) throw searchFailure;
  return ids;
}
