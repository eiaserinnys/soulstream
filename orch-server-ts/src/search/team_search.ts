import { runPoolQuery } from "../runtime/live_db_sql.js";
import { searchAtom, type Identity } from "./team_atom.js";
import { searchSessions } from "./team_sessions.js";
import type { CardMcpReadService } from "../cards/card_mcp_read.js";
import type { CogitoSearchProvider, CogitoSearchAccess } from "../cogito/cogito_routes.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { searchText } from "./team_text.js";

const weights = { atom: 2, document: 1, page: 1, card: 1, session: 0.5 };
type Kind = keyof typeof weights;
type Hit = {
  kind: Kind;
  number?: number | null;
  block_id?: string | null;
  node_id?: string | null;
  may_be_out_of_date?: boolean;
  id: string;
  folder_id: string | null;
  title: string;
  excerpt: string;
  updated_at: unknown;
};
type Batch = { results: Hit[]; reason?: string; partial?: boolean };
export type SearchDependencies = {
  atom?: Parameters<typeof import("../atom/atom_person_keys.js").callAtomAsPerson>[0];
  sql: SqlClient;
  cards: () => Promise<Pick<CardMcpReadService, "searchCards">>;
  sessions: CogitoSearchProvider;
};

export function merge(batches: Hit[][], limit: number) {
  const ranked = batches
    .flatMap((rows) => rows.slice(0, 10).map((hit, i) => ({ hit, score: weights[hit.kind] / (61 + i) })))
    .sort((a, b) => b.score - a.score);
  const cap = Math.max(1, Math.floor(Math.min(limit, ranked.length) / 2));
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
  deps: SearchDependencies,
  access: CogitoSearchAccess,
  admin: boolean,
  q: string,
  limit: number,
  signal: AbortSignal,
  deadlineAt: number,
  identify: () => Promise<Identity>,
  exclude?: string,
  words?: readonly string[],
) {
  const { sql, cards, sessions } = deps;
  const folders = await runPoolQuery(signal, () => sql<{ id: string; name: string }[]>`SELECT id,name FROM folders
    WHERE NOT archived AND id NOT IN ('claude','llm')
    AND (${!access.restricted} OR id=ANY(${sql.array([...(access.allowedFolderIds ?? [])])}::text[]))`, console.error);
  signal.throwIfAborted();
  const names = new Map(folders.map((f) => [f.id, f.name]));
  const ids = [...names.keys()];
  const empty = { results: [], reason: "empty_query" };
  const noTerms = { results: [], reason: "no_searchable_terms" };
  async function text(kind: "document" | "page"): Promise<Batch> {
    if (!words) return searchText(sql, kind, q, ids, admin, deadlineAt, signal);
    if (!words.length) return noTerms;
    const batches = await Promise.allSettled(words.map((word) => searchText(sql, kind, word, ids, admin, deadlineAt, signal)));
    const found = new Map<string, { hit: Hit; count: number }>();
    for (const batch of batches) {
      if (batch.status === "rejected") continue;
      for (const hit of batch.value.results) {
        const seen = found.get(hit.id);
        if (seen) {
          seen.count++;
          // Keep the first matching block and its excerpt without changing the page’s rank.
          if (!seen.hit.block_id && hit.block_id) seen.hit = hit;
        } else found.set(hit.id, { hit, count: 1 });
      }
    }
    const results = [...found.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map((row) => row.hit);
    return batches.some((b) => b.status === "rejected")
      ? { results, partial: true, reason: "source_failed" }
      : { results };
  }
  const response = await collect(
    {
      atom: async () =>
        words?.length === 0
          ? noTerms
          : q
            ? searchAtom(deps, words?.map((w) => w.replace(/^#/, "")).join(" OR ") ?? q, identify, signal)
            : empty,
      document: () => text("document"),
      page: () => text("page"),
      async card() {
        if (words?.length === 0) return noTerms;
        if (!q) return empty;
        const found = await (await cards()).searchCards({ query: words?.join(" ") ?? q, limit: 10 }, ids, signal);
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
        return searchSessions(sql, sessions, q, ids, signal, deadlineAt, exclude);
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
