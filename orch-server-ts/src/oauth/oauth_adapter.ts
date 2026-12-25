import { errors, type Adapter, type AdapterPayload } from "oidc-provider";
import type postgres from "postgres";
import { recordChange } from "../audit/audit_writer.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";

/** Provider storage; consume uses a conditional UPDATE so only one exchange wins. */
export function oauthAdapter(sql: SqlClient, mcpResource?: string) {
  return (kind: string): Adapter => ({
    async upsert(id, payload, expiresIn) {
      const expiresAt = expiresIn === undefined ? null : new Date(Date.now() + expiresIn * 1000);
      const save = (query: postgres.ISql) => query`
        INSERT INTO oauth_entities (kind, id, payload, expires_at, grant_id)
        VALUES (${kind}, ${id}, ${sql.json(payload as postgres.JSONValue)}, ${expiresAt}, ${payload.grantId ?? null})
        ON CONFLICT (kind, id) DO UPDATE SET payload = EXCLUDED.payload,
          expires_at = EXCLUDED.expires_at, grant_id = EXCLUDED.grant_id
        RETURNING (xmax = 0) AS inserted
      `;
      const data = payload as AdapterPayload & { resources?: Record<string, string>; aud?: string };
      if (mcpResource && kind === "Grant" && data.resources?.[mcpResource] === "mcp") {
        await sql.begin(async tx => {
          const [row] = await save(tx);
          if (row?.inserted) await recordChange(tx, {
            action: "mcp.app.connect", channel: "web", userId: payload.accountId,
            itemKind: "connected_app", itemId: id,
          });
        });
      } else if (mcpResource && payload.grantId &&
          (data.aud === mcpResource || payload.resource === mcpResource || payload.scope === "mcp")) {
        await sql.begin(async tx => {
          const [grant] = await tx`SELECT id FROM oauth_entities
            WHERE kind = 'Grant' AND id = ${payload.grantId} AND expires_at > now() FOR KEY SHARE`;
          if (!grant) throw new errors.InvalidGrant("MCP grant is no longer active");
          await save(tx);
        });
      } else {
        await save(sql);
      }
    },
    async find(id) {
      if (kind === "Client") {
        const [client] = await sql`
          SELECT client_id, name AS client_name, client_secret, redirect_uris,
                 token_endpoint_auth_method, first_party AS soulstream_first_party, allow_mcp
          FROM oidc_clients WHERE client_id = ${id} AND enabled
        `;
        if (client) {
          const { allow_mcp, ...metadata } = client;
          return {
            ...metadata, application_type: "web", soulstream_client_kind: "admin_web",
            grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
            scope: allow_mcp ? "openid profile email mcp" : "openid profile email",
          };
        }
      }
      const rows = await sql<{ payload: AdapterPayload; consumed_at: Date | null }[]>`
        SELECT payload, consumed_at FROM oauth_entities
        WHERE kind = ${kind} AND id = ${id} AND (expires_at IS NULL OR expires_at > now())
      `;
      const row = rows[0];
      if (kind === "Client" && row) {
        delete row.payload.soulstream_client_kind;
        delete row.payload.soulstream_first_party;
      }
      return row ? { ...row.payload, ...(row.consumed_at ? { consumed: Math.floor(row.consumed_at.getTime() / 1000) } : {}) } : undefined;
    },
    async findByUid(uid) {
      const rows = await sql<{ payload: AdapterPayload }[]>`
        SELECT payload FROM oauth_entities WHERE kind = ${kind} AND payload->>'uid' = ${uid}
          AND (expires_at IS NULL OR expires_at > now()) LIMIT 1
      `;
      return rows[0]?.payload;
    },
    async findByUserCode(userCode) {
      const rows = await sql<{ payload: AdapterPayload }[]>`
        SELECT payload FROM oauth_entities WHERE kind = ${kind} AND payload->>'userCode' = ${userCode}
          AND (expires_at IS NULL OR expires_at > now()) LIMIT 1
      `;
      return rows[0]?.payload;
    },
    async consume(id) {
      const rows = await sql<{ id: string }[]>`
        UPDATE oauth_entities SET consumed_at = now()
        WHERE kind = ${kind} AND id = ${id} AND consumed_at IS NULL
          AND (expires_at IS NULL OR expires_at > now()) RETURNING id
      `;
      if (!rows.length) throw new errors.InvalidGrant("authorization artifact already consumed");
    },
    async destroy(id) { await sql`DELETE FROM oauth_entities WHERE kind = ${kind} AND id = ${id}`; },
    async revokeByGrantId(grantId) { await sql`DELETE FROM oauth_entities WHERE grant_id = ${grantId}`; },
  });
}
