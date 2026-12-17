import { describe, expect, it } from "vitest";

import { createApp, parseOrchServerConfig } from "../src/index.js";
import type { NodeCredentialResolver, NodePrincipal } from "../src/node_credentials/types.js";
import { createLiveAuthTokenResolver } from "../src/runtime/live_auth_route_provider.js";
import { configWith } from "./orch_test_config.js";

const SERVICE_TOKEN = "shared-token";
const SYSTEM_TOKEN = "system-token";
const PAIRED_TOKEN = "paired-token";
const NODE_ID = "node-a";

const PRINCIPAL: NodePrincipal = {
  credential_id: "credential-1",
  node_id: NODE_ID,
  company_pc: false,
};

const CODEX_PROTECTED_THREADS = {
  openCardCount: 3,
  persistentSessionCount: 2,
  protectedThreadIds: ["claude-session-a", "claude-session-b"],
};

const CARD_PRUNE_STATE = {
  cards: [
    { number: 12, status: "done", statusChangedAt: "2026-01-02T03:04:05.000Z" },
    { number: 15, status: "cancelled", statusChangedAt: "2026-01-03T03:04:05.000Z" },
  ],
};

const ROUTES = [
  { url: "/api/maintenance/codex-protected-threads", expected: CODEX_PROTECTED_THREADS },
  { url: "/api/maintenance/card-prune-state", expected: CARD_PRUNE_STATE },
] as const;

const nodeCredentials: NodeCredentialResolver = {
  resolve: (token) => (token === PAIRED_TOKEN ? PRINCIPAL : null),
  onRevoked: () => () => {},
};

function createTestApp() {
  const config = parseOrchServerConfig({
    environment: "production",
    databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
    authBearerToken: SERVICE_TOKEN,
    systemBearerToken: SYSTEM_TOKEN,
  });
  const resolveTokenAccess = createLiveAuthTokenResolver({
    configProvider: configWith({
      environment: "production",
      auth_bearer_token: SERVICE_TOKEN,
      system_bearer_token: SYSTEM_TOKEN,
    }),
    nodeCredentials,
  });
  return createApp({
    config,
    productionAuth: { resolveTokenAccess, nodeCredentials },
    maintenanceRoutes: {
      systemBearerToken: SYSTEM_TOKEN,
      auth: {
        configuredToken: SERVICE_TOKEN,
        environment: "production",
        nodeCredentials,
      },
      provider: {
        codexProtectedThreads: async () => CODEX_PROTECTED_THREADS,
        cardPruneState: async () => CARD_PRUNE_STATE,
      },
    },
  });
}

async function request(url: string, headers: Record<string, string> = {}) {
  const app = createTestApp();
  try {
    return await app.inject({ method: "GET", url, headers });
  } finally {
    await app.close();
  }
}

describe("maintenance read routes", () => {
  it.each(ROUTES)("serves $url to a worker request", async ({ url, expected }) => {
    const response = await request(url, {
      authorization: `Bearer ${SERVICE_TOKEN}`,
      "x-soulstream-node-id": NODE_ID,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(expected);
  });

  it.each(ROUTES)("serves $url to a paired node credential for its own node", async ({ url, expected }) => {
    const response = await request(url, {
      authorization: `Bearer ${PAIRED_TOKEN}`,
      "x-soulstream-node-id": NODE_ID,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(expected);
  });

  it.each(ROUTES)("rejects $url for a paired node credential with another node header", async ({ url }) => {
    const response = await request(url, {
      authorization: `Bearer ${PAIRED_TOKEN}`,
      "x-soulstream-node-id": "node-b",
    });
    expect(response.statusCode).toBe(403);
  });

  it.each(ROUTES)("serves $url to the system bearer token", async ({ url, expected }) => {
    const response = await request(url, { authorization: `Bearer ${SYSTEM_TOKEN}` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(expected);
  });

  it.each(ROUTES)("rejects $url for a system token with a session header", async ({ url }) => {
    const response = await request(url, {
      authorization: `Bearer ${SYSTEM_TOKEN}`,
      "x-soulstream-agent-session-id": "session-a",
    });
    expect(response.statusCode).toBe(403);
  });

  it.each(ROUTES)("rejects $url for the shared token without a node header", async ({ url }) => {
    const response = await request(url, { authorization: `Bearer ${SERVICE_TOKEN}` });
    expect(response.statusCode).toBe(403);
  });

  it.each(ROUTES)("rejects $url for a worker request with a session header", async ({ url }) => {
    const response = await request(url, {
      authorization: `Bearer ${SERVICE_TOKEN}`,
      "x-soulstream-node-id": NODE_ID,
      "x-soulstream-agent-session-id": "session-a",
    });
    expect(response.statusCode).toBe(403);
  });

  it.each(ROUTES)("rejects $url without authentication", async ({ url }) => {
    const response = await request(url);
    expect(response.statusCode).toBe(401);
  });
});
