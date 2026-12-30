import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerOAuthRoutes, type OAuthRouteOptions } from "../../src/oauth/oauth_routes.js";

it("creates one signing key on first use and serves only its public parts across restarts", async () => {
  let stored: unknown;
  let inserts = 0;
  const sql = Object.assign(async (query: TemplateStringsArray, payload?: unknown) => {
    if (query.join("").includes("INSERT INTO oauth_entities")) {
      inserts++;
      stored = payload;
    }
    return stored ? [{ payload: stored }] : [];
  }, {
    begin: (run: (tx: unknown) => Promise<void>) => run(async () => []),
    json: (value: unknown) => value,
  });
  async function fetchKeys() {
    const app = Fastify();
    try {
      registerOAuthRoutes(app, { issuer: "http://localhost", sql: sql as unknown as OAuthRouteOptions["sql"] });
      const response = await app.inject("/api/oauth/jwks");
      expect(response.statusCode).toBe(200);
      return response.json().keys;
    } finally {
      await app.close();
    }
  }
  const keys = await fetchKeys();
  expect(keys[0]).toMatchObject({ kty: "RSA", alg: "RS256", use: "sig" });
  expect(keys[0]).not.toHaveProperty("d");
  expect(await fetchKeys()).toEqual(keys);
  expect(inserts).toBe(1);
});
