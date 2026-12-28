import type { BoardAuditActor } from "../audit/board_audit_actor.js";
import { SessionResourceAccessError } from "./session_resource_access.js";
import { personName, type HomeProvisioner } from "../folders/homes.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { multiUserState } from "../settings/multi_user.js";
import { PersistentSessionApiError } from "./persistent_session_api_error.js";

export const fixedName = "The main PAS name follows the person's name.";

export function mainPasName(displayName: unknown, email: string, language?: string) {
  const name = personName(displayName, email);
  switch (language) {
    case "en":
      return name + "'s PAS";
    case "ja":
      return name + "のPAS";
    case "zh-Hans":
      return name + "的 PAS";
    default:
      return name + "의 PAS";
  }
}

export function unavailable(reason: string, message: string): never {
  throw new PersistentSessionApiError(409, "bootstrap_unavailable", message, { reason });
}

export type MainPasOptions = {
  sql: LivePostgresSql;
  provisionHome: HomeProvisioner;
  broadcastRename: (id: string) => Promise<void>;
  models: (email: string, node: string) => Promise<readonly { id: string; available: boolean; backend: string }[]>;
  canUse: (user: string, agent: string) => Promise<boolean>;
  remove: (id: string) => Promise<unknown>;
  language?: string;
};

export class MainPas {
  constructor(readonly options: MainPasOptions) {}

  async enabled() {
    return (await multiUserState(this.options.sql)).enabled;
  }

  async person(user: string) {
    const [row] = await this.options.sql`
      SELECT email, display_name, is_admin FROM users WHERE id=${user} AND NOT disabled`;
    if (!row) throw new PersistentSessionApiError(403, "PERSON_REQUIRED", "An active person is required");
    const email = String(row.email);
    return { email, admin: row.is_admin === true, name: mainPasName(row.display_name, email, this.options.language) };
  }

  async home(user: string, email: string) {
    const read = async () => (await this.options.sql`SELECT id FROM folders WHERE home_user_id=${user}`)[0]?.id;
    let id = await read();
    if (!id) {
      await this.options.provisionHome(email);
      id = await read();
    }
    if (!id) unavailable("home_unavailable", "The person's home could not be created");
    return String(id);
  }

  async find(user: string) {
    const [row] = await this.options.sql`
      SELECT session_id FROM sessions WHERE pas_kind='main' AND agent_owner_user_id=${user}`;
    return row ? String(row.session_id) : null;
  }

  async classifyExtras(user: string) {
    await this.options.sql`
      UPDATE sessions SET pas_kind='extra' WHERE agent_owner_user_id=${user} AND pas_kind IS NULL
      AND metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb`;
  }

  async register(id: string, user: string, home: string) {
    const [row] = await this.options.sql`
      WITH owned_home AS (
        SELECT id FROM folders WHERE id=${home} AND home_user_id=${user} FOR SHARE
      )
      UPDATE sessions SET pas_kind='main' FROM owned_home WHERE session_id=${id} AND agent_owner_user_id=${user}
        AND folder_id=owned_home.id AND pas_kind IS DISTINCT FROM 'team'
        AND metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
      RETURNING session_id`;
    if (!row) unavailable("registration_failed", "The worker did not confirm ownership and persistence in the home");
  }

  async syncName(user: string) {
    const { sql, language, broadcastRename } = this.options;
    if (!sql.begin) throw new Error("Main PAS rename requires a transaction");
    const changed = await sql.begin(async (tx) => {
      const [row] = await tx`
        SELECT s.session_id,s.display_name,u.email,u.display_name AS person FROM users u
        JOIN sessions s ON s.agent_owner_user_id=u.id AND s.pas_kind='main'
        WHERE u.id=${user} FOR UPDATE OF s`;
      if (!row) return;
      const name = mainPasName(row.person, String(row.email), language);
      if (row.display_name === name) return;
      await tx`SELECT session_rename(${row.session_id}, ${name})`;
      return String(row.session_id);
    });
    if (changed) await broadcastRename(changed);
  }
}

export async function requireMainPasAdmin(sql: LivePostgresSql, actor?: BoardAuditActor) {
  if (actor?.actorKind === "user" && actor.actorUserId && !actor.actorSessionId && !actor.ownedAgent) {
    const id = actor.actorUserId;
    const [admin] = await sql`
      SELECT 1 FROM users WHERE is_admin AND NOT disabled AND
        (id::text=${id} OR email=lower(btrim(${id})) OR
         id IN (SELECT user_id FROM user_email_aliases WHERE email=lower(btrim(${id}))))`;
    if (admin) return;
  }
  throw new SessionResourceAccessError("MAIN_PAS_REQUIRED", "Only an Admin can delete a main PAS", 403);
}
