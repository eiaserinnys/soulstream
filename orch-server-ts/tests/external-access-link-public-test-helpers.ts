import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

export const UNAUTHORIZED_BODY = {
  error: { code: "unauthorized", message: "Unauthorized" },
};

export function expectLinkHeaders(response: {
  headers: Record<string, unknown>;
}): void {
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.headers["referrer-policy"]).toBe("no-referrer");
  expect(response.headers["access-control-allow-origin"]).toBeUndefined();
}

export async function withApp<T>(
  app: FastifyInstance,
  run: (app: FastifyInstance) => Promise<T>,
): Promise<T> {
  try {
    return await run(app);
  } finally {
    await app.close();
  }
}
