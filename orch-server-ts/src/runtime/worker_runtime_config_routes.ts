import { isRecord } from "@soulstream/wire-schema/json-record";
import type { FastifyInstance, FastifyRequest } from "fastify";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { sendRuntimeConfigError } from "../system/runtime_config_http.js";
import { resolveWorkerRuntimeConfig } from "../system/runtime_config_resolver.js";
import {
  RuntimeConfigError,
  fillUnsetCentralWorkerDefaults,
  getCentralRuntimeConfig,
  getNodeRuntimeConfigs,
  runtimeConfigUnavailable,
  seedNodeRuntimeConfigIfAbsent,
  type FillResult,
} from "../system/runtime_config_store.js";

const OPENCODE_GO_API_KEY_NAMES = ["opencode-go-api-key"];

export type WorkerRuntimeConfigRoutesOptions = {
  sql: () => Promise<SqlClient>;
};

export const workerRuntimeConfigRouteAuthRequirements = {
  "GET /api/worker-config/runtime": true,
  "POST /api/worker-config/seed": true,
} as const;

function invalid(message: string): RuntimeConfigError {
  return new RuntimeConfigError(422, "RUNTIME_CONFIG_INVALID", message);
}

function resolveRequestedNodeId(
  request: FastifyRequest,
  explicitNodeId: unknown,
): { nodeId: string } | { denied: true } {
  const query = isRecord(request.query) ? request.query : {};
  const headerNodeId = request.headers["x-soulstream-node-id"];
  const principal = request.nodeCredentialPrincipal ?? null;
  const fromQuery = typeof query.node_id === "string" ? query.node_id : undefined;
  const fromBody = typeof explicitNodeId === "string" ? explicitNodeId : undefined;
  const nodeId = (fromBody ?? fromQuery ?? (typeof headerNodeId === "string" ? headerNodeId : undefined) ?? principal?.node_id ?? "").trim();
  if (nodeId.length === 0) throw invalid("node_id is required.");
  if (principal !== null && principal.node_id !== nodeId) return { denied: true };
  return { nodeId };
}

async function readOpencodeGoApiKey(sql: SqlClient): Promise<string> {
  try {
    const rows = await sql<{ name: string; value: string }[]>`
      SELECT name, value FROM mcp_secrets WHERE name = ANY(${OPENCODE_GO_API_KEY_NAMES})
    `;
    return rows.find((row) => row.name === "opencode-go-api-key")?.value ?? "";
  } catch {
    throw runtimeConfigUnavailable();
  }
}

async function seedWorkerConfig(
  sql: SqlClient,
  body: Record<string, unknown>,
  nodeId: string,
): Promise<{ fill: FillResult; nodeSeeded: boolean }> {
  const patch: Record<string, unknown> = {};
  if (body.workerDefaults !== undefined) patch.workerDefaults = body.workerDefaults;
  if (body.atom !== undefined) patch.atom = body.atom;
  if (body.integrations !== undefined) patch.integrations = body.integrations;
  const updatedBy = `worker:${nodeId}`;
  const fill = await fillUnsetCentralWorkerDefaults(sql, patch, updatedBy);
  const nodeConfig = body.nodeConfig === undefined ? {} : body.nodeConfig;
  const nodeSeed = await seedNodeRuntimeConfigIfAbsent(sql, nodeId, nodeConfig, updatedBy);
  return { fill, nodeSeeded: nodeSeed.seeded };
}

export function registerWorkerRuntimeConfigRoutes(
  app: FastifyInstance,
  options: WorkerRuntimeConfigRoutesOptions,
): void {
  app.get("/api/worker-config/runtime", async (request, reply) => {
    try {
      const resolvedNode = resolveRequestedNodeId(request, undefined);
      if ("denied" in resolvedNode) {
        return reply.code(403).send({
          detail: {
            error: {
              code: "NODE_CREDENTIAL_NODE_MISMATCH",
              message: "Node credential does not match the requested node_id.",
            },
          },
        });
      }
      const sql = await options.sql();
      const central = await getCentralRuntimeConfig(sql);
      if (!central.exists || central.config === null) {
        return reply.code(404).send({
          detail: {
            error: {
              code: "RUNTIME_CONFIG_NOT_FOUND",
              message: "Central runtime config is not initialized.",
            },
          },
        });
      }
      const nodeConfigs = await getNodeRuntimeConfigs(sql);
      const opencodeGoApiKey = await readOpencodeGoApiKey(sql);
      const config = resolveWorkerRuntimeConfig({
        centralConfig: central.config,
        nodeConfigs: { nodes: nodeConfigs.nodes },
        nodeId: resolvedNode.nodeId,
        opencodeGoApiKey,
      });
      return {
        version: Math.max(central.version, nodeConfigs.version),
        centralVersion: central.version,
        nodeConfigsVersion: nodeConfigs.version,
        nodeId: resolvedNode.nodeId,
        config,
      };
    } catch (error) {
      return sendRuntimeConfigError(reply, error);
    }
  });

  app.post("/api/worker-config/seed", async (request, reply) => {
    try {
      const body = request.body;
      if (!isRecord(body)) throw invalid("Request body must be an object.");
      const resolvedNode = resolveRequestedNodeId(request, body.nodeId);
      if ("denied" in resolvedNode) {
        return reply.code(403).send({
          detail: {
            error: {
              code: "NODE_CREDENTIAL_NODE_MISMATCH",
              message: "Node credential does not match the requested node_id.",
            },
          },
        });
      }
      const sql = await options.sql();
      const { fill, nodeSeeded } = await seedWorkerConfig(sql, body, resolvedNode.nodeId);
      const nodeConfigs = await getNodeRuntimeConfigs(sql);
      return {
        nodeId: resolvedNode.nodeId,
        seeded: nodeSeeded,
        centralFilled: fill.updated,
        centralVersion: fill.version,
        nodeConfigsVersion: nodeConfigs.version,
        version: Math.max(fill.version, nodeConfigs.version),
      };
    } catch (error) {
      return sendRuntimeConfigError(reply, error);
    }
  });
}
