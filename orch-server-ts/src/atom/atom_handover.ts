import type { TransactionSql } from "postgres";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LiveConfigProviderBoundary } from "../runtime/live_provider_dependencies.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";

export const atomStates = ["not_connected", "no_account", "waiting", "closed", "manual"] as const;
type State = typeof atomStates[number];
type Config = LiveConfigProviderBoundary["getConfig"];
type Tx = TransactionSql<any>;
type Access = { atom_person_id: string | null; atom_key_ids: string[] };

export async function beginHandover(tx: Tx, user: string, actor?: string) {
  await tx`UPDATE invitations SET revoked_at=now() WHERE created_by=${user}
    AND accepted_at IS NULL AND revoked_at IS NULL`;
  await tx`UPDATE handovers SET atom_retry_at=NULL WHERE user_id=${user} AND ended_at IS NOT NULL`;
  await tx`INSERT INTO handovers(user_id, started_by, atom_state, atom_retry_at)
    VALUES (${user}, (SELECT id FROM users WHERE email=${actor ?? null}), 'waiting', now())
    ON CONFLICT (user_id) WHERE ended_at IS NULL DO NOTHING`;
}

export async function endHandover(tx: Tx, user: string) {
  await tx`UPDATE handovers SET ended_at=now(), atom_failures=0,
    atom_retry_at=CASE WHEN atom_state <> 'not_connected' AND
      (atom_person_id IS NOT NULL OR cardinality(atom_key_ids)>0) THEN now() END
    WHERE user_id=${user} AND ended_at IS NULL`;
}

export async function changeAtomAccess(tx: Tx, config: Config | undefined, user: string, email: string,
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
      const [row] = await tx`SELECT admin_key FROM atom_connection WHERE server_url=${url}`;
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

// A fresh process picks up due rows even when permission auto-sync is disabled.
// Serialize against a return and skip attempts already running in another worker.
export async function retryAtomHandovers(sql: SqlClient, config: Config | undefined, user?: string) {
  const due = await sql`SELECT id FROM handovers WHERE atom_retry_at <= now()
    AND (${user ?? null}::uuid IS NULL OR user_id=${user ?? null})`;
  for (const { id } of due) {
    await sql.begin(async tx => {
      const [row] = await tx`SELECT h.*, u.email FROM handovers h JOIN users u ON u.id=h.user_id
        WHERE h.id=${id} AND atom_retry_at<=now() AND u.disabled=(ended_at IS NULL)
        FOR UPDATE OF h SKIP LOCKED`;
      if (!row) return;
      const access: Access = { atom_person_id: row.atom_person_id, atom_key_ids: row.atom_key_ids };
      const state = await changeAtomAccess(tx, config, row.user_id, row.email, !!row.ended_at, access);
      const retry = state === "waiting";
      const delay = Math.min(300, 30 * 2 ** row.atom_failures);
      const message = retry ? (row.ended_at ? "Atom access restoration pending" : "Atom access may still be open")
        : state === "manual" ? "Check this account and its keys in Atom" : null;
      await tx`UPDATE handovers SET atom_state=${state}, atom_person_id=${access.atom_person_id},
        atom_key_ids=${access.atom_key_ids}, atom_error=${message},
        atom_failures=${retry ? row.atom_failures + 1 : 0},
        atom_retry_at=${retry ? new Date(Date.now() + delay * 1000) : null} WHERE id=${id}`;
    });
  }
}
