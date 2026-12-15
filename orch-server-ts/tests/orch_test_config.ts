import { vi } from "vitest";

import { parseOrchServerConfig, type OrchServerTsConfig } from "../src/config.js";
import type { LiveConfigProviderBoundary } from "../src/index.js";

export function createTestOrchConfig(
  overrides: Record<string, unknown> = {},
): OrchServerTsConfig {
  return parseOrchServerConfig({
    environment: "test",
    legacyServiceTokenAccess: "off",
    databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
    authBearerToken: "test-token",
    ...overrides,
  });
}

export function configWith(values: Record<string, unknown>): LiveConfigProviderBoundary {
  values = { legacy_service_token_access: "off", ...values };
  return {
    getConfig: vi.fn(async () => values),
    requireConfig: vi.fn(async (key: string) => {
      if (!(key in values)) throw new Error(`${key} is required`);
      return values[key];
    }),
  };
}
