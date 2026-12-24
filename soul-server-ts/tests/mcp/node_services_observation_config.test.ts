import { describe, expect, it } from "vitest";

import { resolveNodeServicesObservation } from "../../src/mcp/node_services_observation_config.js";

describe("resolveNodeServicesObservation", () => {
  it("returns undefined when no endpoint pair is configured", () => {
    expect(resolveNodeServicesObservation({})).toBeUndefined();
  });

  it("builds an endpoint only when both URL and direct token exist", () => {
    expect(resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
    })).toBeUndefined();
    expect(resolveNodeServicesObservation({
      hanielOrchToken: "orch-token",
    })).toBeUndefined();
    expect(resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      hanielDashboardToken: "dashboard-token",
      hanielOrchToken: "orch-token",
    })).toEqual({
      dashboard: {
        baseUrl: "http://127.0.0.1:9300",
        token: "dashboard-token",
      },
    });
  });

  it("ignores token file and vault sources", () => {
    expect(resolveNodeServicesObservation({
      HANIEL_ORCH_URL: "http://127.0.0.1:9400",
      HANIEL_ORCH_TOKEN_FILE: "/run/secrets/orch",
      HANIEL_ORCH_VAULT_ENV_FILE: "/run/secrets/vault.env",
    } as unknown as Parameters<typeof resolveNodeServicesObservation>[0])).toBeUndefined();
    expect(resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      HANIEL_DASHBOARD_TOKEN_FILE: "/run/secrets/dashboard",
    } as unknown as Parameters<typeof resolveNodeServicesObservation>[0])).toBeUndefined();
  });

  it("keeps both endpoints when both direct token pairs are complete", () => {
    expect(resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      hanielDashboardToken: "dashboard-token",
      HANIEL_ORCH_URL: "http://127.0.0.1:9400",
      hanielOrchToken: "orch-token",
    })).toEqual({
      dashboard: {
        baseUrl: "http://127.0.0.1:9300",
        token: "dashboard-token",
      },
      orch: {
        baseUrl: "http://127.0.0.1:9400",
        token: "orch-token",
      },
    });
  });
});
