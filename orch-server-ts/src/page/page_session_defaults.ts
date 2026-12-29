import { readFolders } from "./page_access.js";
import type { PageReadQuerySql } from "./page_repository_reads.js";

export interface PageSessionDefaultsDto {
  agentId: string | null;
  nodeId: string | null;
  modelPreset: string | null;
  sourcePageId: string;
  sourceBlockId: string;
}

interface SessionDefaultsRow extends Record<string, unknown> {
  id: string;
  page_id: string;
  position_key: string;
  properties: Record<string, unknown>;
}

export async function resolvePageSessionDefaults(
  sql: PageReadQuerySql,
  pageId: string,
  maxPages = 64,
): Promise<PageSessionDefaultsDto | null> {
  if (maxPages <= 0) return null;
  const local = await sql<readonly SessionDefaultsRow[]>`
    SELECT id, page_id, position_key, properties FROM blocks
    WHERE page_id = ${pageId} AND block_type = 'session_defaults'
    ORDER BY position_key, id`;
  for (const row of local) {
    const result = sessionDefaultsDto(row);
    if (result) return result;
  }
  if (maxPages <= 1) return null;

  const folders = readFolders();
  // UNION visits each directed mount once, even on cycles and diamond graphs.
  const rows = await sql<(SessionDefaultsRow & { child: string; entry: string })[]>`
    WITH RECURSIVE mounts(child, page_id, entry, pos) AS (
      SELECT NULL::text, ${pageId}::text, NULL::text, NULL::text
      UNION
      SELECT m.page_id, source.page_id, source.id, source.position_key
      FROM mounts m
      JOIN block_links link ON link.link_kind = 'mount'
      JOIN blocks source ON source.id = link.source_block_id
      JOIN pages parent ON parent.id = source.page_id
      LEFT JOIN blocks target ON target.id = link.target_block_id
      WHERE (link.target_page_id = m.page_id OR target.page_id = m.page_id)
        AND source.page_id <> m.page_id
        AND (${folders === null} OR parent.folder_id = ANY(${sql.array(folders ?? [])}::text[]))
    ), ancestors AS (
      SELECT DISTINCT m.entry, b.id, b.page_id, b.parent_id, 0 AS depth, ARRAY[b.id]::text[] AS path
      FROM mounts m JOIN blocks b ON b.id = m.entry
      UNION ALL
      SELECT a.entry, b.id, b.page_id, b.parent_id, a.depth + 1, a.path || b.id
      FROM ancestors a JOIN blocks b ON b.id = a.parent_id AND b.page_id = a.page_id
      WHERE NOT b.id = ANY(a.path)
    )
    SELECT m.child, m.page_id, m.entry, b.id, CASE WHEN b.block_type = 'session_defaults' THEN b.properties ELSE '{}'::jsonb END AS properties, b.position_key
    FROM mounts m JOIN ancestors a ON a.entry = m.entry JOIN blocks b ON b.id = a.id
    WHERE a.depth = 0 OR b.block_type = 'session_defaults'
    ORDER BY m.page_id, m.pos, m.entry, a.depth`;

  // The first incoming mount decides which ancestor chain applies to a page.
  const parents = new Map<string, Map<string, typeof rows>>();
  for (const row of rows) {
    const entries = parents.get(row.child) ?? new Map<string, typeof rows>();
    const chain = entries.get(row.entry) ?? [];
    chain.push(row);
    entries.set(row.entry, chain);
    parents.set(row.child, entries);
  }
  const visited = new Set([pageId]);
  const queue = [pageId];
  for (const child of queue) {
    for (const chain of parents.get(child)?.values() ?? []) {
      const parent = chain[0]!.page_id;
      if (visited.has(parent)) continue;
      if (visited.size >= maxPages) return null;
      visited.add(parent);
      queue.push(parent);
      for (const row of chain) {
        const result = sessionDefaultsDto(row);
        if (result) return result;
      }
    }
  }
  return null;
}

function sessionDefaultsDto(row: SessionDefaultsRow): PageSessionDefaultsDto | null {
  const scope = optionalTrimmedString(row.properties.scope);
  const agentId = optionalTrimmedString(row.properties.agentId);
  const nodeId = optionalTrimmedString(row.properties.nodeId);
  const modelPreset = optionalTrimmedString(row.properties.modelPreset);
  if (!scope || (!agentId && !nodeId)) return null;
  return {
    agentId,
    nodeId,
    modelPreset,
    sourcePageId: row.page_id,
    sourceBlockId: row.id,
  };
}

function optionalTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}
