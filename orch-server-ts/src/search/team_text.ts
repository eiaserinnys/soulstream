import { withSearchDeadline } from "./team_deadline.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";

// Keep these boundaries identical to migration 052, including the C locale's
// symbol gaps (❌Failed, ✓Done, ■Title, ₩5000, 20°C). English matches whole
// words only: hand does not match handover. Both changes require a new index.
function runs(value: string) {
  return String.raw`
    SELECT parts[1] AS cjk, parts[2] AS word
    FROM regexp_split_to_table(lower(normalize(${value}, NFKC) COLLATE "default"),
      U&'[[:space:][:punct:]\0085\2000-\200A\2028\2029‐-‟•…«»·¿×€→★✅、。〈-】〔-〟・\FE0E\FE0F\+01F300-\+01FAFF]+'
    ) AS piece(value)
    CROSS JOIN LATERAL regexp_matches(piece.value COLLATE "C",
      '([ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)|([^ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)', 'g') AS run(parts)`;
}

// All interpolated fragments below are fixed SQL. User input stays in $1/$2.
const documents = `SELECT id,title,folder_id,updated_at,NULL::text AS block_id,title || ' ' || body AS content
  FROM markdown_documents WHERE folder_id = ANY($2::text[])
  AND text_search_terms(title || ' ' || body) COLLATE "C" @> text_search_terms($1)`;
const pages = `SELECT p.id,p.title,p.folder_id,p.updated_at,b.id AS block_id,b.text_plain AS content
  FROM blocks b JOIN pages p ON p.id=b.page_id
  WHERE NOT p.archived AND (p.folder_id = ANY($2::text[]) OR ($3 AND p.folder_id IS NULL))
  AND text_search_terms(text_plain) COLLATE "C" @> text_search_terms($1)
  UNION ALL
  SELECT id,title,folder_id,updated_at,NULL,title FROM pages
  WHERE NOT archived AND (folder_id = ANY($2::text[]) OR ($3 AND folder_id IS NULL))
  AND text_search_terms(title) COLLATE "C" @> text_search_terms($1)`;

export function textQuery(kind: "document" | "page") {
  return `WITH words AS MATERIALIZED (${runs("$1::text")}),
    candidates AS (${kind === "document" ? documents : pages}),
    verified AS (
      SELECT DISTINCT ON (id) id,title,folder_id,updated_at,block_id,
        substring(normalize(content,NFKC) FROM greatest(1, strpos(lower(normalize(content,NFKC)),
          (SELECT coalesce(cjk,word) FROM words LIMIT 1))-50) FOR 180) AS excerpt
      FROM candidates
      WHERE NOT EXISTS (
        SELECT FROM words q WHERE NOT EXISTS (
          SELECT FROM (${runs("content")}) t
          WHERE q.word=t.word OR q.cjk=t.cjk OR (length(q.cjk)>1 AND strpos(t.cjk,q.cjk)>0)
        )
      )
      ORDER BY id,block_id
    )
    SELECT * FROM verified ORDER BY updated_at DESC,id LIMIT 10`;
}

type Row = {
  id: string;
  title: string;
  folder_id: string | null;
  updated_at: Date;
  block_id: string | null;
  excerpt: string;
};

export async function searchText(
  sql: SqlClient,
  kind: "document" | "page",
  q: string,
  ids: string[],
  admin: boolean,
  deadlineAt = Date.now() + 14900,
) {
  // Empty containment matches every row, even for a nonempty oversized query.
  const [terms] = await sql`SELECT cardinality(text_search_terms(${q})) AS count`;
  if (!terms?.count) return { results: [], reason: "no_searchable_terms" };
  const params = [q, sql.array(ids), ...(kind === "page" ? [admin] : [])];
  const rows = await withSearchDeadline(sql, deadlineAt, (tx) => tx.unsafe<Row[]>(textQuery(kind), params));
  return {
    results: rows.map(({ block_id, ...row }) => ({ ...row, kind, ...(kind === "page" ? { block_id } : {}) })),
  };
}
