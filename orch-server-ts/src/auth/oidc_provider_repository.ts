import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { randomUUID } from "node:crypto";

export type OidcProvider = {
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  enabled: boolean;
};

export type OidcProviderCredentials = OidcProvider & { clientSecret: string };
export type OidcProviderInput = Omit<OidcProviderCredentials, "id"> & { id?: string };

function provider(row: Record<string, unknown>): OidcProvider {
  return {
    id: String(row.id),
    name: String(row.name),
    issuer: String(row.issuer),
    clientId: String(row.client_id),
    enabled: row.enabled === true,
  };
}

/** Public reads deliberately select no secret; only login retrieves credentials. */
export function createOidcProviderRepository(sqlResolver: LiveDbSqlResolver) {
  return {
    async list(): Promise<OidcProvider[]> {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`SELECT id, name, issuer, client_id, enabled FROM oidc_providers ORDER BY name, id`;
      return rows.map(provider);
    },
    async getCredentials(id: string): Promise<OidcProviderCredentials | null> {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`SELECT id, name, issuer, client_id, client_secret, enabled FROM oidc_providers WHERE id = ${id}`;
      const row = rows[0];
      return row ? { ...provider(row), clientSecret: String(row.client_secret) } : null;
    },
    async create(input: OidcProviderInput): Promise<OidcProvider> {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        INSERT INTO oidc_providers (id, name, issuer, client_id, client_secret, enabled)
        VALUES (${input.id ?? randomUUID()}, ${input.name}, ${input.issuer}, ${input.clientId}, ${input.clientSecret}, ${input.enabled})
        RETURNING id, name, issuer, client_id, enabled
      `;
      return provider(rows[0]!);
    },
    async update(id: string, input: OidcProviderInput): Promise<OidcProvider | null> {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        UPDATE oidc_providers SET name = ${input.name}, issuer = ${input.issuer},
          client_id = ${input.clientId}, client_secret = ${input.clientSecret},
          enabled = ${input.enabled}, updated_at = NOW()
        WHERE id = ${id} RETURNING id, name, issuer, client_id, enabled
      `;
      return rows[0] ? provider(rows[0]) : null;
    },
    async delete(id: string): Promise<boolean> {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`DELETE FROM oidc_providers WHERE id = ${id} RETURNING id`;
      return rows.length > 0;
    },
  };
}
