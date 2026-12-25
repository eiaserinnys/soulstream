import type { FastifyInstance, FastifyRequest } from "fastify";
import { recordChange } from "../audit/audit_writer.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { mcpOAuthScope } from "./oauth_access.js";

export const connectedAppsRouteAuthRequirements = {
  "GET /api/oauth/connected-apps": true,
  "DELETE /api/oauth/connected-apps/:id": true,
} as const;

export function registerConnectedAppsRoutes(
  app: FastifyInstance,
  sql: SqlClient,
  resource: string | undefined,
  resolvePerson: ((request: FastifyRequest) => Promise<{ id: string } | null>) | undefined,
) {
  app.get("/api/oauth/connected-apps", async (request, reply) => {
    const user = await resolvePerson?.(request);
    if (!user) return reply.code(401).send({ detail: "Authentication required" });
    reply.header("Cache-Control", "no-store");
    if (!resource) return { apps: [] };

    const apps = await sql`
      SELECT grant_row.id, COALESCE(web_client.name, native_client.payload->>'client_name') AS name,
        to_timestamp((grant_row.payload->>'iat')::double precision) AS "connectedAt",
        grant_row.expires_at AS "expiresAt"
      FROM oauth_entities grant_row
      LEFT JOIN oidc_clients web_client ON web_client.client_id = grant_row.payload->>'clientId'
      LEFT JOIN oauth_entities native_client ON native_client.kind = 'Client' AND native_client.id = grant_row.payload->>'clientId'
      WHERE grant_row.kind = 'Grant' AND grant_row.payload->>'accountId' = ${user.id}
        AND grant_row.payload->'resources'->>${resource} = ${mcpOAuthScope}
        AND grant_row.expires_at > now()
        AND (web_client.id IS NOT NULL OR native_client.id IS NOT NULL)
      ORDER BY "connectedAt" DESC, grant_row.id
    `;
    return { apps };
  });

  app.delete<{ Params: { id: string } }>("/api/oauth/connected-apps/:id", async (request, reply) => {
    const user = await resolvePerson?.(request);
    if (!user) return reply.code(401).send({ detail: "Authentication required" });
    const { id } = request.params;
    const removed = resource && await sql.begin(async tx => {
      const [grant] = await tx`
        DELETE FROM oauth_entities
        WHERE kind = 'Grant' AND id = ${id} AND payload->>'accountId' = ${user.id}
          AND payload->'resources'->>${resource} = ${mcpOAuthScope} AND expires_at > now()
        RETURNING id
      `;
      if (!grant) return false;
      await tx`DELETE FROM oauth_entities WHERE grant_id = ${id}`;
      await recordChange(tx, {
        action: "mcp.app.disconnect", channel: "web", userId: user.id,
        itemKind: "connected_app", itemId: id,
      });
      return true;
    });
    if (!removed) return reply.code(404).send({ detail: "Connected app not found" });
    return reply.code(204).send();
  });
}
