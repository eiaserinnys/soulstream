import type { FastifyReply } from "fastify";

import { RuntimeConfigError } from "./runtime_config_store.js";

export function sendRuntimeConfigError(reply: FastifyReply, error: unknown) {
  const known = error instanceof RuntimeConfigError
    ? error
    : new RuntimeConfigError(
      503,
      "RUNTIME_CONFIG_UNAVAILABLE",
      "Runtime configuration is unavailable.",
    );
  return reply.code(known.statusCode).send({
    detail: { error: { code: known.code, message: known.message, issues: known.issues } },
  });
}
