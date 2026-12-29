import { createAtomAdminClient } from "../atom/atom_admin_client.js";
import { createAtomConnectionRepository } from "../atom/atom_connection_repository.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export async function cardAccess(sql: LivePostgresSql, url: string, issuer: string, ids: string[]) {
  const client = createAtomAdminClient(url, () => createAtomConnectionRepository(sql).readKey(url));
  const data = await client.cardAccess(ids).catch(() => null);
  if (!data) return "Atom unavailable.";
  if (data.cards.length !== ids.length || data.cards.some((card, i) => !card.found || card.card_id !== ids[i]))
    return "Unknown Atom card.";
  const subjects = (people: typeof data.readers) =>
    new Set(people.flatMap((p) => p.identities.filter((i) => i.issuer === issuer).map((i) => i.subject)));
  return { readers: subjects(data.readers), writers: subjects(data.writers) };
}
