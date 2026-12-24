import { isRecord } from "@soulstream/wire-schema/json-record";
import type { FastifyInstance, FastifyReply } from "fastify";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";
import { sendRuntimeConfigError } from "../system/runtime_config_http.js";
import {
  createDefaultCentralRuntimeConfig,
  maskCentralRuntimeConfig,
  maskNodeRuntimeConfig,
  maskNodeRuntimeConfigs,
} from "../system/runtime_config_schema.js";
import {
  RuntimeConfigError,
  deleteNodeRuntimeConfig,
  getCentralRuntimeConfig,
  getNodeRuntimeConfigs,
  upsertCentralRuntimeConfig,
  upsertNodeRuntimeConfig,
  type CentralRuntimeConfigValidator,
} from "../system/runtime_config_store.js";

export type RuntimeConfigRoutesProvider = AdminAccessProvider & {
  sql: () => Promise<SqlClient>;
  validateCentralRuntimeConfig?: CentralRuntimeConfigValidator;
};

export const runtimeConfigRouteAuthRequirements = {
  "GET /api/admin/settings/runtime-config": true,
  "PUT /api/admin/settings/runtime-config": true,
  "GET /api/admin/settings/node-runtime-configs": true,
  "PUT /api/admin/settings/node-runtime-configs/:nodeId": true,
  "DELETE /api/admin/settings/node-runtime-configs/:nodeId": true,
} as const;

const invalidBodyHandler = (_error: unknown, _request: unknown, reply: FastifyReply) =>
  reply.code(400).send({
    detail: {
      error: {
        code: "RUNTIME_CONFIG_INVALID",
        message: "Invalid runtime configuration request.",
      },
    },
  });

function invalid(message: string): RuntimeConfigError {
  return new RuntimeConfigError(422, "RUNTIME_CONFIG_INVALID", message);
}

function parseExpectedVersion(
  body: unknown,
  allowZero: boolean,
): { expectedVersion: number; body: Record<string, unknown> } {
  if (!isRecord(body)) throw invalid("Request body must be an object.");
  const expectedVersion = body.expectedVersion;
  if (
    typeof expectedVersion !== "number"
    || !Number.isSafeInteger(expectedVersion)
    || expectedVersion < (allowZero ? 0 : 1)
  ) {
    throw invalid(
      allowZero
        ? "expectedVersion must be a non-negative integer."
        : "expectedVersion must be a positive integer.",
    );
  }
  return { expectedVersion, body };
}

function parseConfigBody(body: unknown): { expectedVersion: number; config: Record<string, unknown> } {
  const parsed = parseExpectedVersion(body, true);
  if (!isRecord(parsed.body.config)) throw invalid("config must be an object.");
  return { expectedVersion: parsed.expectedVersion, config: parsed.body.config };
}

function parseNodeId(params: unknown): string {
  const nodeId = isRecord(params) ? params.nodeId : undefined;
  if (typeof nodeId !== "string" || nodeId.trim().length === 0) {
    throw invalid("nodeId is required.");
  }
  return nodeId;
}

export function registerRuntimeConfigRoutes(
  app: FastifyInstance,
  provider: RuntimeConfigRoutesProvider,
): void {
  app.get("/api/admin/settings/runtime-config", async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    try {
      const sql = await provider.sql();
      const result = await getCentralRuntimeConfig(sql);
      if (!result.exists || result.config === null) {
        return {
          version: 0,
          exists: false,
          config: maskCentralRuntimeConfig(createDefaultCentralRuntimeConfig()),
        };
      }
      return {
        version: result.version,
        exists: true,
        config: maskCentralRuntimeConfig(result.config),
      };
    } catch (error) {
      return sendRuntimeConfigError(reply, error);
    }
  });

  app.put("/api/admin/settings/runtime-config", { errorHandler: invalidBodyHandler }, async (request, reply) => {
    const email = await requireAdmin(request, reply, provider);
    if (email === undefined) return reply;
    try {
      const { expectedVersion, config } = parseConfigBody(request.body);
      const sql = await provider.sql();
      const result = await upsertCentralRuntimeConfig(
        sql,
        config,
        expectedVersion,
        email,
        provider.validateCentralRuntimeConfig,
      );
      return {
        version: result.version,
        exists: true,
        config: maskCentralRuntimeConfig(result.config),
      };
    } catch (error) {
      return sendRuntimeConfigError(reply, error);
    }
  });

  app.get("/api/admin/settings/node-runtime-configs", async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    try {
      const sql = await provider.sql();
      const result = await getNodeRuntimeConfigs(sql);
      return {
        version: result.version,
        nodes: maskNodeRuntimeConfigs(result.nodes),
      };
    } catch (error) {
      return sendRuntimeConfigError(reply, error);
    }
  });

  app.put(
    "/api/admin/settings/node-runtime-configs/:nodeId",
    { errorHandler: invalidBodyHandler },
    async (request, reply) => {
      const email = await requireAdmin(request, reply, provider);
      if (email === undefined) return reply;
      try {
        const nodeId = parseNodeId(request.params);
        const { expectedVersion, config } = parseConfigBody(request.body);
        const sql = await provider.sql();
        const result = await upsertNodeRuntimeConfig(
          sql,
          nodeId,
          config,
          expectedVersion,
          email,
          isRecord(request.body) ? request.body.unsetOverrides : undefined,
        );
        return {
          version: result.version,
          nodeId,
          config: maskNodeRuntimeConfig(result.config),
        };
      } catch (error) {
        return sendRuntimeConfigError(reply, error);
      }
    },
  );

  app.delete(
    "/api/admin/settings/node-runtime-configs/:nodeId",
    { errorHandler: invalidBodyHandler },
    async (request, reply) => {
      const email = await requireAdmin(request, reply, provider);
      if (email === undefined) return reply;
      try {
        const nodeId = parseNodeId(request.params);
        const { expectedVersion } = parseExpectedVersion(request.body, false);
        const sql = await provider.sql();
        const result = await deleteNodeRuntimeConfig(sql, nodeId, expectedVersion, email);
        return { version: result.version };
      } catch (error) {
        return sendRuntimeConfigError(reply, error);
      }
    },
  );
}
