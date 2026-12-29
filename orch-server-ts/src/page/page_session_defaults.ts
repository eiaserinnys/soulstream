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
  // Append newly discovered parents in mount order. The cursor visits each
  // page once, and the first incoming mount fixes its physical ancestor chain.
  const mounts = await sql<{ page_id: string; block_id: string }[]>`
    WITH RECURSIVE walk(ids, entries, cursor_index) AS (
      SELECT ARRAY[${pageId}]::text[], ARRAY[NULL]::text[], 1
      UNION ALL
      SELECT w.ids || next.ids, w.entries || next.entries, w.cursor_index + 1
      FROM walk w
      CROSS JOIN LATERAL (
        SELECT array_agg(p.page_id ORDER BY p.page_id) AS ids,
               array_agg(p.block_id ORDER BY p.page_id) AS entries
        FROM (
          SELECT source.page_id, (array_agg(source.id ORDER BY source.position_key, source.id))[1] AS block_id
          FROM block_links link
          JOIN blocks source ON source.id = link.source_block_id
          JOIN pages parent ON parent.id = source.page_id
          LEFT JOIN blocks target ON target.id = link.target_block_id
          WHERE link.link_kind = 'mount'
            AND (link.target_page_id = w.ids[w.cursor_index] OR target.page_id = w.ids[w.cursor_index])
            AND NOT source.page_id = ANY(w.ids)
            AND (${folders === null} OR parent.folder_id = ANY(${sql.array(folders ?? [])}::text[]))
          GROUP BY source.page_id ORDER BY source.page_id
          LIMIT ${maxPages}::int - cardinality(w.ids)
        ) p
      ) next
      WHERE w.cursor_index <= cardinality(w.ids) AND cardinality(w.ids) < ${maxPages}
    )
    SELECT ids[i] AS page_id, entries[i] AS block_id
    FROM (SELECT * FROM walk ORDER BY cursor_index DESC LIMIT 1) last_step
    CROSS JOIN LATERAL generate_series(2, cardinality(ids)) i ORDER BY i`;
  if (!mounts.length) return null;

  const rows = await sql<readonly SessionDefaultsRow[]>`
    WITH RECURSIVE ancestors AS (
      SELECT b.id, b.page_id, b.parent_id, input.ord, 0 AS depth, ARRAY[b.id]::text[] AS path
      FROM unnest(${sql.array(mounts.map(m => m.block_id))}::text[],
                  ${sql.array(mounts.map(m => m.page_id))}::text[])
        WITH ORDINALITY AS input(block_id, page_id, ord)
      JOIN blocks b ON b.id = input.block_id AND b.page_id = input.page_id
      UNION ALL
      SELECT b.id, b.page_id, b.parent_id, a.ord, a.depth + 1, a.path || b.id
      FROM ancestors a JOIN blocks b ON b.id = a.parent_id AND b.page_id = a.page_id
      WHERE NOT b.id = ANY(a.path)
    )
    SELECT b.id, b.page_id, b.properties, b.position_key
    FROM ancestors a JOIN blocks b ON b.id = a.id
    WHERE b.block_type = 'session_defaults' ORDER BY a.ord, a.depth`;
  for (const row of rows) {
    const result = sessionDefaultsDto(row);
    if (result) return result;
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
