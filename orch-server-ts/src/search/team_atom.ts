import { z } from "zod";
import { callAtomAsPerson } from "../atom/atom_person_keys.js";
import type { SearchDependencies } from "./team_search.js";

const cards = z.array(
  z.object({
    card_id: z.string(),
    node_id: z.string().nullable(),
    title: z.string(),
    snippet: z.string(),
    node_path: z.array(z.string()),
    may_be_out_of_date: z.boolean().default(false),
  }),
);
const envelope = z.object({
  isError: z.literal(false).optional(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })).length(1),
});
export type Identity = { id: string } | { reason: "shared_run" | "shared_folder" };

export async function searchAtom(
  deps: SearchDependencies,
  query: string,
  identify: () => Promise<Identity>,
  signal: AbortSignal,
) {
  const skip = (reason: string) => ({ results: [], partial: true, reason });
  try {
    const person = await identify();
    if ("reason" in person) return skip(person.reason);
    const [user] = await deps.sql`SELECT email FROM users WHERE id=${person.id}`;
    if (user?.email === "owner@local") return skip("local_owner");
    if (!deps.atom) return skip("disconnected");
    if (signal.aborted) return skip("timeout");
    const answer = await callAtomAsPerson(
      deps.atom, person.id, "team_search",
      { name: "search_cards", arguments: { query, strategy: "strict", limit: 10 } },
      signal,
    );
    if ("reason" in answer) {
      if (signal.aborted) return skip("timeout");
      return skip(answer.reason === "forbidden" ? "unavailable" : answer.reason);
    }
    const text = envelope.parse(answer.result).content[0]!.text;
    return {
      results: cards.parse(JSON.parse(text)).map((card) => ({
        kind: "atom" as const,
        id: card.card_id,
        title: card.title,
        excerpt: card.snippet,
        folder_id: null,
        updated_at: null,
        node_id: card.node_id,
        path: card.node_path,
        may_be_out_of_date: card.may_be_out_of_date,
      })),
    };
  } catch {
    return skip(signal.aborted ? "timeout" : "unavailable");
  }
}
