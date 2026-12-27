import type { CardMcpReadService } from "../cards/card_mcp_read.js";
import type { CogitoSearchProvider, CogitoSearchAccess } from "../cogito/cogito_routes.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { searchText } from "./team_text.js";

const weights = { document: 1, page: 1, card: 1, session: 0.5 };
type Kind = keyof typeof weights;
type Hit = {
  kind: Kind;
  id: string;
  folder_id: string | null;
  title: string;
  excerpt: string;
  updated_at: unknown;
};
type Batch = { results: Hit[]; reason?: string; partial?: boolean };
export type SearchDependencies = {
  sql: SqlClient;
  cards: () => Promise<Pick<CardMcpReadService, "searchCards">>;
  sessions: CogitoSearchProvider;
};

export function merge(batches: Hit[][], limit: number) {
  const ranked = batches
    .flatMap((rows) => rows.slice(0, 10).map((hit, i) => ({ hit, score: weights[hit.kind] / (61 + i) })))
    .sort((a, b) => b.score - a.score);
  const cap = Math.ceil(Math.min(limit, ranked.length) / 2);
  const counts = new Map<Kind, number>();
  const results: Hit[] = [];
  while (ranked.length && results.length < limit) {
    const index = ranked.findIndex(({ hit }) => (counts.get(hit.kind) ?? 0) < cap);
    const { hit } = ranked.splice(Math.max(0, index), 1)[0]!;
    results.push(hit);
    counts.set(hit.kind, (counts.get(hit.kind) ?? 0) + 1);
  }
  return results;
}

export async function collect(load: Record<Kind, () => Promise<Batch>>, limit: number, signal: AbortSignal) {
  const sources = await Promise.all(
    (Object.keys(weights) as Kind[]).map(async (kind) => {
      let timeout!: () => void;
      const expired = new Promise<Batch>((resolve) => {
        timeout = () => resolve({ results: [], partial: true, reason: "timeout" });
        if (signal.aborted) timeout();
        else signal.addEventListener("abort", timeout, { once: true });
      });
      try {
        const batch = await Promise.race([expired, load[kind]()]);
        return { kind, ...batch };
      } catch {
        return { kind, results: [], partial: true, reason: "source_failed" };
      } finally {
        signal.removeEventListener("abort", timeout);
      }
    }),
  );
  return {
    results: merge(
      sources.map((s) => s.results),
      limit,
    ),
    sources: sources.map(({ kind, partial, reason }) => ({
      kind,
      status: partial ? "partial" : "complete",
      reason: reason ?? null,
    })),
  };
}

export async function teamSearch(
  { sql, cards, sessions }: SearchDependencies,
  access: CogitoSearchAccess,
  admin: boolean,
  q: string,
  limit: number,
  signal: AbortSignal,
  deadlineAt: number,
) {
  const folders = await sql<{ id: string; name: string }[]>`SELECT id,name FROM folders
    WHERE NOT archived AND id NOT IN ('claude','llm')
    AND (${!access.restricted} OR id=ANY(${sql.array([...(access.allowedFolderIds ?? [])])}::text[]))`;
  const names = new Map(folders.map((f) => [f.id, f.name]));
  const ids = [...names.keys()];
  const empty = { results: [], reason: "empty_query" };
  const response = await collect(
    {
      document: () => searchText(sql, "document", q, ids, admin),
      page: () => searchText(sql, "page", q, ids, admin),
      async card() {
        if (!q) return empty;
        const found = await (await cards()).searchCards({ query: q, limit: 10 }, ids);
        return {
          results: found.results.map((c) => ({
            kind: "card",
            id: c.id,
            title: c.title,
            number: c.number,
            status: c.status,
            folder_id: c.folderId,
            excerpt: c.snippet,
            updated_at: c.updatedAt,
          })),
        };
      },
      async session() {
        if (!q) return empty;
        const found = await sessions.search({
          q,
          top_k: 10,
          allowedFolderIds: ids,
          signal,
          deadlineAt,
          include_session_results: true,
          session_search_mode: "lexical",
          search_session_id: true,
          include_turn_summaries: true,
          include_highlight: true,
          include_story: true,
        });
        const incomplete =
          found.search_status?.search ??
          Object.values(found.search_status?.session_sources ?? {}).find((s) => s.status === "partial");
        return {
          partial: !!incomplete,
          ...(incomplete ? { reason: incomplete.reason ?? "incomplete" } : {}),
          results: (found.session_results ?? []).flatMap((s) => {
            if (typeof s.folder_id !== "string" || !names.has(s.folder_id)) return [];
            return [
              {
                kind: "session" as const,
                id: String(s.session_id),
                folder_id: s.folder_id,
                title: String(s.title ?? s.session_id),
                excerpt: String(s.excerpt ?? "").slice(0, 240),
                updated_at: s.updated_at,
              },
            ];
          }),
        };
      },
    },
    limit,
    signal,
  );
  return {
    ...response,
    results: response.results.map((hit) => ({
      ...hit,
      folder_name: hit.folder_id ? names.get(hit.folder_id) : null,
    })),
  };
}
