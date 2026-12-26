import type { TransactionSql } from "postgres";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LiveConfigProviderBoundary } from "../runtime/live_provider_dependencies.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";

export const atomStates = ["not_connected", "no_account", "waiting", "closed", "manual"] as const;
type State = typeof atomStates[number];
type Config = LiveConfigProviderBoundary["getConfig"];
type Tx = TransactionSql<any>;
export type Access = { atom_person_id: string | null; atom_key_ids: string[] };

export async function beginHandover(tx: Tx, user: string, actor?: string) {
  await tx`UPDATE invitations SET revoked_at=now() WHERE created_by=${user}
    AND accepted_at IS NULL AND revoked_at IS NULL`;
  const pending = await tx`UPDATE handovers SET atom_retry_at=NULL WHERE user_id=${user}
    AND ended_at IS NOT NULL AND atom_retry_at IS NOT NULL RETURNING atom_person_id, atom_key_ids`;
  const person = pending.find(row => row.atom_person_id)?.atom_person_id ?? null;
  const keys = [...new Set(pending.flatMap(row => row.atom_key_ids as string[]))];
  await tx`INSERT INTO handovers(user_id, started_by, atom_state, atom_retry_at, atom_person_id, atom_key_ids)
    VALUES (${user}, (SELECT id FROM users WHERE email=${actor ?? null}), 'waiting', now(), ${person}, ${keys})
    ON CONFLICT (user_id) WHERE ended_at IS NULL DO NOTHING`;
}

export async function endHandover(tx: Tx, user: string) {
  await tx`UPDATE handovers SET ended_at=now(), atom_failures=0,
    atom_retry_at=CASE WHEN atom_state <> 'not_connected' AND
      (atom_person_id IS NOT NULL OR cardinality(atom_key_ids)>0) THEN now() END
    WHERE user_id=${user} AND ended_at IS NULL`;
}

// A refused delete keeps the user. Restore active users and retain the
// closure record for disabled users until their next return.
export async function recoverRefusedDelete(tx: Tx, user: string, disabled: boolean, access: Access) {
  if (!access.atom_person_id && !access.atom_key_ids.length) return;
  await tx`INSERT INTO handovers(user_id, ended_at, atom_state, atom_retry_at, atom_person_id, atom_key_ids)
    VALUES (${user}, CASE WHEN ${disabled} THEN NULL ELSE now() END, 'waiting', now(),
      ${access.atom_person_id}, ${access.atom_key_ids})
    ON CONFLICT (user_id) WHERE ended_at IS NULL DO UPDATE SET
      atom_person_id=COALESCE(EXCLUDED.atom_person_id, handovers.atom_person_id),
      atom_key_ids=ARRAY(SELECT DISTINCT unnest(handovers.atom_key_ids || EXCLUDED.atom_key_ids)),
      atom_state='waiting', atom_retry_at=now()`;
}

export async function changeAtomAccess(tx: Tx | SqlClient, config: Config | undefined, user: string, email: string,
  restore: boolean, access: Access): Promise<State> {
  const [connection] = await tx`SELECT server_url FROM atom_connection`;
  if (!connection?.server_url) return "not_connected";
  try {
    const settings = await config?.();
    const url = String(settings?.atom_server_url ?? "").trim().replace(/\/+$/, "");
    if (!settings?.atom_enabled || connection.server_url !== url) return "not_connected";
    const issuer = settings.soulstream_public_url;
    if (!issuer) return "manual";
    const client = createAtomAdminClient(url, async () => {
      const [row] = await tx`SELECT admin_key FROM atom_connection WHERE server_url=${url}
        AND (NOT ${restore} OR EXISTS (SELECT 1 FROM users WHERE id=${user} AND NOT disabled))`;
      return row?.admin_key;
    });
    const people = await client.people();
    const person = people.find(p => p.identities.some(i => i.confirmed && i.issuer === issuer && i.subject === user));
    let manual = !person && people.some(p => p.email.toLowerCase() === email.toLowerCase());
    if (person && person.is_active !== restore && (!restore || person.id === access.atom_person_id)) {
      try {
        await client.setPersonActive(person.id, restore);
        if (!restore) access.atom_person_id = person.id;
      } catch (error) {
        // Atom may have applied a PATCH before the reply was lost. We
        // observed the account active just before sending it.
        if (!restore && error instanceof AtomAdminError && error.reason === "unavailable") access.atom_person_id = person.id;
        if (!(error instanceof AtomAdminError && error.reason === "refused")) throw error;
        manual = true;
      }
    }
    const linked = await tx`SELECT atom_key_id FROM atom_profile_keys
      WHERE user_id=${user} AND atom_key_id IS NOT NULL AND (enabled OR NOT ${restore})`;
    const ids = new Set(linked.map(row => row.atom_key_id));
    if (ids.size) {
      for (const key of await client.keys()) {
        if (!ids.has(key.id) || key.is_active === restore || (restore && !access.atom_key_ids.includes(key.id))) continue;
        try {
          await client.setKeyActive(key.id, restore);
          if (!restore && !access.atom_key_ids.includes(key.id)) access.atom_key_ids.push(key.id);
        } catch (error) {
          if (!restore && error instanceof AtomAdminError && error.reason === "unavailable" &&
              !access.atom_key_ids.includes(key.id)) access.atom_key_ids.push(key.id);
          if (!(error instanceof AtomAdminError && error.reason === "refused")) throw error;
          manual = true;
        }
      }
    }
    if (manual) return "manual";
    return person || access.atom_key_ids.length ? "closed" : "no_account";
  } catch (error) {
    if (error instanceof AtomAdminError) {
      if (error.reason === "disconnected") return "not_connected";
      if (error.reason === "refused") return "manual";
    }
    return "waiting";
  }
}

// Recovery work for one user runs in order, including a disable queued
// during a restore. Do not occupy a pool connection while restoring.
const running = new Map<string, Promise<unknown>>();

export async function withAtomAccess<T>(user: string, work: () => Promise<T>): Promise<T> {
  const previous = running.get(user);
  const attempt = previous ? previous.then(work, work) : work();
  running.set(user, attempt);
  try {
    return await attempt;
  } finally {
    if (running.get(user) === attempt) running.delete(user);
  }
}

export async function retryAtomHandovers(sql: SqlClient, config: Config | undefined, user?: string) {
  const due = await sql`SELECT id, user_id, ended_at FROM handovers WHERE atom_retry_at <= now()
    AND (${user ?? null}::uuid IS NULL OR user_id=${user ?? null})`;
  for (const { id, user_id, ended_at } of due) {
    await withAtomAccess(user_id, async () => {
      if (ended_at) {
        await processHandover(sql, config, id, true);
      } else {
        await sql.begin(async tx => {
          // A return must see every ID closed by an in-flight departure.
          await tx`SELECT id FROM handovers WHERE id=${id} AND ended_at IS NULL FOR UPDATE`;
          await processHandover(tx, config, id, false);
        });
      }
    });
  }
}

async function processHandover(tx: Tx | SqlClient, config: Config | undefined, id: string, restore: boolean) {
  const [row] = await tx`SELECT h.*, u.email FROM handovers h JOIN users u ON u.id=h.user_id
    WHERE h.id=${id} AND atom_retry_at<=now() AND u.disabled=(ended_at IS NULL)
      AND (ended_at IS NOT NULL)=${restore}`;
  if (!row) return;
  const access: Access = { atom_person_id: row.atom_person_id, atom_key_ids: row.atom_key_ids };
  const state = await changeAtomAccess(tx, config, row.user_id, row.email, restore, access);
  const retry = state === "waiting";
  const delay = Math.min(300, 30 * 2 ** row.atom_failures);
  const message = retry ? (restore ? "Atom access restoration pending" : "Atom access may still be open")
    : state === "manual" ? "Check this account and its keys in Atom" : null;
  await tx`UPDATE handovers SET atom_state=${state}, atom_person_id=${access.atom_person_id},
    atom_key_ids=${access.atom_key_ids}, atom_error=${message},
    atom_failures=${retry ? row.atom_failures + 1 : 0},
    atom_retry_at=${retry ? new Date(Date.now() + delay * 1000) : null} WHERE id=${id} AND atom_retry_at IS NOT NULL`;
}
