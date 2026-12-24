import { isDeepStrictEqual } from "node:util";

import { isRecord } from "@soulstream/wire-schema/json-record";
import type { FastifyInstance, FastifyRequest } from "fastify";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { sendRuntimeConfigError } from "../system/runtime_config_http.js";
import { resolveWorkerRuntimeConfig } from "../system/runtime_config_resolver.js";
import {
  runtimeConfigPatchSchema,
  type CentralRuntimeConfig,
  type NodeRuntimeConfigOverrides,
  type RuntimeConfigPatch,
} from "../system/runtime_config_schema.js";
import {
  GLOBAL_INTEGRATION_SECRET_KEYS,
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

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildWorkerSeedOverrides(
  patch: RuntimeConfigPatch,
  baseline: CentralRuntimeConfig,
): { overrides: NodeRuntimeConfigOverrides; conflictKeys: string[] } {
  const overrides: NodeRuntimeConfigOverrides = {};
  if (patch.workerDefaults !== undefined) {
    const differing: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch.workerDefaults)) {
      if (value === undefined) continue;
      const baselineValue = (baseline.workerDefaults as unknown as Record<string, unknown>)[key];
      if (!isDeepStrictEqual(value, baselineValue)) differing[key] = value;
    }
    if (Object.keys(differing).length > 0) {
      overrides.workerDefaults = differing as NodeRuntimeConfigOverrides["workerDefaults"];
    }
  }
  if (patch.atom !== undefined) {
    const { enabled, serverUrl, ruleRootIds } = patch.atom;
    if (enabled !== undefined && enabled !== baseline.atom.enabled) {
      overrides.atomEnabled = enabled;
    }
    if (serverUrl !== undefined && serverUrl !== baseline.atom.serverUrl) {
      overrides.atomServerUrl = serverUrl;
    }
    if (ruleRootIds !== undefined && !isDeepStrictEqual(ruleRootIds, baseline.atom.ruleRootIds)) {
      overrides.atomRuleRootIds = [...ruleRootIds];
    }
  }
  const conflictKeys: string[] = [];
  if (patch.integrations !== undefined) {
    const integrations = patch.integrations;
    const hasHanielValue = integrations.hanielOrchUrl !== undefined
      || integrations.hanielOrchToken !== undefined;
    if (hasHanielValue) {
      const nodeUrl = nonEmpty(integrations.hanielOrchUrl);
      const nodeToken = nonEmpty(integrations.hanielOrchToken);
      if (nodeUrl === undefined) {
        overrides.hanielOrchUrl = null;
        overrides.hanielOrchToken = "";
      } else {
        if (nodeUrl !== nonEmpty(baseline.integrations.hanielOrchUrl)) {
          overrides.hanielOrchUrl = nodeUrl;
        }
        if (nodeToken !== undefined
          && nodeToken !== nonEmpty(baseline.integrations.hanielOrchToken)) {
          overrides.hanielOrchToken = nodeToken;
        }
      }
    }
    for (const key of GLOBAL_INTEGRATION_SECRET_KEYS) {
      const value = nonEmpty(integrations[key]);
      if (value !== undefined && value !== baseline.integrations[key]) conflictKeys.push(key);
    }
  }
  return { overrides, conflictKeys };
}

export async function seedWorkerConfig(
  sql: SqlClient,
  body: Record<string, unknown>,
  nodeId: string,
): Promise<{ fill: FillResult; nodeSeeded: boolean; conflictKeys: string[] }> {
  const patch: Record<string, unknown> = {};
  if (body.workerDefaults !== undefined) patch.workerDefaults = body.workerDefaults;
  if (body.atom !== undefined) patch.atom = body.atom;
  if (body.integrations !== undefined) patch.integrations = body.integrations;
  const updatedBy = `worker:${nodeId}`;
  const fill = await fillUnsetCentralWorkerDefaults(sql, patch, updatedBy);
  let parsedPatch: RuntimeConfigPatch;
  try {
    parsedPatch = runtimeConfigPatchSchema.parse(patch);
  } catch {
    throw invalid("Runtime config patch is invalid");
  }
  const central = await getCentralRuntimeConfig(sql);
  const baseline = central.config;
  const nodeConfigInput = body.nodeConfig === undefined ? {} : body.nodeConfig;
  let nodeWithoutOverrides: unknown = nodeConfigInput;
  if (isRecord(nodeWithoutOverrides)) {
    const copy = structuredClone(nodeWithoutOverrides);
    delete copy.overrides;
    nodeWithoutOverrides = copy;
  }
  let conflictKeys: string[] = [];
  let nodeConfig = nodeWithoutOverrides;
  if (baseline !== null) {
    const seedOverrides = buildWorkerSeedOverrides(parsedPatch, baseline);
    conflictKeys = seedOverrides.conflictKeys;
    if (Object.keys(seedOverrides.overrides).length > 0 && isRecord(nodeConfig)) {
      nodeConfig = { ...nodeConfig, overrides: seedOverrides.overrides };
    }
  }
  const nodeSeed = await seedNodeRuntimeConfigIfAbsent(sql, nodeId, nodeConfig, updatedBy);
  return {
    fill,
    nodeSeeded: nodeSeed.seeded,
    conflictKeys: nodeSeed.seeded ? conflictKeys : [],
  };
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
      if (!Object.hasOwn(nodeConfigs.nodes, resolvedNode.nodeId)) {
        throw new RuntimeConfigError(
          404,
          "RUNTIME_CONFIG_NODE_NOT_FOUND",
          "Node runtime config was not found.",
        );
      }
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
      const { fill, nodeSeeded, conflictKeys } = await seedWorkerConfig(
        sql,
        body,
        resolvedNode.nodeId,
      );
      for (const key of conflictKeys) {
        request.log.warn(
          { nodeId: resolvedNode.nodeId, key },
          "Worker seed skipped a differing global secret key; keeping the central value",
        );
      }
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
