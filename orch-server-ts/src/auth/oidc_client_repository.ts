import { recordChange } from "../audit/audit_writer.js";
import { randomBytes } from "node:crypto";
import type { LiveDbSqlResolver, LivePostgresSql } from "../runtime/live_db_sql.js";

type Registration = {
  name: string;
  redirect_uris: string[];
  first_party: boolean;
  enabled: boolean;
  allowAdminDirectory?: boolean;
  allowAuditIngest?: boolean;
  allowMcp?: boolean;
  token_endpoint_auth_method: "client_secret_basic" | "client_secret_post";
};

const secret = () => "ss_sec_" + randomBytes(32).toString("base64url");

export function createOidcClientRepository(resolver: LiveDbSqlResolver) {
  async function change(action: string, actor: string | undefined, run: (tx: LivePostgresSql) => Promise<Readonly<Record<string, unknown>> | undefined>) {
    const sql = await resolver.resolveSql();
    if (!sql.begin) throw new Error("Database transactions are required");
    return sql.begin(async tx => {
      const row = await run(tx);
      if (row) {
        const [user] = actor ? await tx`SELECT id FROM users WHERE email = ${actor}` : [];
        await recordChange(tx, {
          action, channel: "web", userId: user ? String(user.id) : undefined,
          itemKind: "oidc_client", itemId: String(row.id),
        });
      }
      return row;
    });
  }
  return {
    async list() {
      const sql = await resolver.resolveSql();
      return sql`SELECT id, client_id, name, redirect_uris, token_endpoint_auth_method, first_party, enabled, allow_admin_directory AS "allowAdminDirectory", allow_audit_ingest AS "allowAuditIngest", allow_mcp AS "allowMcp"
        FROM oidc_clients ORDER BY name, id`;
    },
    async create(input: Registration, actor: string) {
      return change("oidc.client.create", actor, async sql => {
        const clientId = "ss_client_" + randomBytes(16).toString("base64url");
        const [row] = await sql`INSERT INTO oidc_clients
          (client_id, client_secret, name, redirect_uris, token_endpoint_auth_method, first_party, enabled, allow_admin_directory, allow_audit_ingest, allow_mcp, created_by)
          VALUES (${clientId}, ${secret()}, ${input.name}, ${input.redirect_uris}, ${input.token_endpoint_auth_method},
            ${input.first_party}, ${input.enabled}, ${input.allowAdminDirectory ?? false}, ${input.allowAuditIngest ?? false}, ${input.allowMcp ?? false}, ${actor})
          RETURNING id, client_id, client_secret, allow_admin_directory AS "allowAdminDirectory", allow_audit_ingest AS "allowAuditIngest", allow_mcp AS "allowMcp"`;
        return row;
      });
    },
    async rotate(id: string, actor?: string) {
      return change("oidc.client.rotate", actor, async sql => {
        const [row] = await sql`UPDATE oidc_clients SET client_secret = ${secret()}, updated_at = now()
          WHERE id = ${id} RETURNING id, client_id, client_secret`;
        return row;
      });
    },
    async update(id: string, input: Partial<Registration>, actor?: string) {
      return change("oidc.client.change", actor, async sql => {
        const [row] = await sql`WITH previous AS (
          SELECT id AS previous_id, first_party AS was_first_party FROM oidc_clients WHERE id = ${id} FOR UPDATE
        ), changed AS (
          UPDATE oidc_clients SET name = COALESCE(${input.name ?? null}, name),
            redirect_uris = COALESCE(${input.redirect_uris ?? null}::text[], redirect_uris),
            token_endpoint_auth_method = COALESCE(${input.token_endpoint_auth_method ?? null}, token_endpoint_auth_method),
            first_party = COALESCE(${input.first_party ?? null}, first_party),
            allow_admin_directory = COALESCE(${input.allowAdminDirectory ?? null}, allow_admin_directory),
            allow_audit_ingest = COALESCE(${input.allowAuditIngest ?? null}, allow_audit_ingest),
            allow_mcp = COALESCE(${input.allowMcp ?? null}, allow_mcp),
            enabled = COALESCE(${input.enabled ?? null}, enabled), updated_at = now()
          FROM previous WHERE id = previous_id
          RETURNING id, client_id, name, redirect_uris, token_endpoint_auth_method, first_party, enabled, allow_admin_directory AS "allowAdminDirectory", allow_audit_ingest AS "allowAuditIngest", allow_mcp AS "allowMcp"
        ), revoked AS (
          DELETE FROM oauth_entities USING changed, previous
          WHERE payload->>'clientId' = changed.client_id
            AND (NOT changed.enabled OR (was_first_party AND NOT changed.first_party AND kind = 'Grant'))
        ) SELECT * FROM changed`;
        return row;
      });
    },
    async remove(id: string, actor?: string) {
      return change("oidc.client.remove", actor, async sql => {
        const [row] = await sql`WITH removed AS (
          DELETE FROM oidc_clients WHERE id = ${id} RETURNING id, client_id
        ), revoked AS (
          DELETE FROM oauth_entities USING removed WHERE payload->>'clientId' = removed.client_id
        ) SELECT id, client_id FROM removed`;
        return row;
      });
    },
  };
}
