import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  createLiveOrchestratorProviderBundle,
  createOrchestratorRuntimeServices,
  parseOrchServerConfig,
} from "../src/index.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

const cases = [
  [{ limit: "50" }, { limit: 50 }],
  [{}, {}],
  [{ feed_display: "1" }, { limit: 30 }],
] as const;

describe("session_list snapshot limit", () => {
  it.each(cases)("passes the live provider limit for %o", async (query, expected) => {
    const loadSessionSnapshot = vi.fn(async () => ({ sessions: [] }));
    const bundle = createLiveOrchestratorProviderBundle({
      modelCatalog: sampleModelCatalogStore(),
      nodeCredentials: null,
      dependencies: stub({
        dbCatalogRepository: stub({ loadSessionSnapshot }),
        configProvider: stub({ getConfig: async () => ({ environment: "test", google_client_id: "" }) }),
      }),
      runtimeServices: runtimeServices(),
      usageSummaryRoutes: stub({}),
      sessionStatisticsRepositoryProvider: stub({}),
      uiEventRepository: stub({}),
    });

    await bundle.runtime.sseReplayRoutes.session.loadSnapshot({ query, headers: {}, cookies: {} } as unknown as FastifyRequest);

    const [input] = loadSessionSnapshot.mock.calls[0] as unknown as [{ limit?: number; offset?: number }];
    expect(input.limit).toBe("limit" in expected ? expected.limit : undefined);
    expect(input.offset).toBe("feed_display" in query ? 0 : undefined);
  });

  it.each(cases.slice(0, 2))("passes the composition limit for %o", async (query, expected) => {
    const services = runtimeServices();
    const load = vi.spyOn(services.sessionSnapshotService, "loadSessionStreamSnapshot");

    await services.routeOptions.sseReplayRoutes.session.loadSnapshot({ query } as unknown as FastifyRequest);

    expect(load).toHaveBeenCalledWith({ feed_display: false, ...expected });
  });
});

function runtimeServices() {
  return createOrchestratorRuntimeServices({
    config,
    nodeCredentials: null,
    flatFolderContentRoutes: stub({}),
    sessionHistoryProvider: stub({}),
    enableSessionActionCommandRoutes: true,
    enableSessionBackgroundScheduleRoutes: true,
  });
}

/** 조립 단계가 만지지만 이 시험이 보지 않는 의존성은 어떤 모양이든 받아 준다. */
function stub(known: Record<string, unknown>): never {
  const target = Object.assign(() => undefined, known);
  return new Proxy(target, {
    get(object, key) {
      if (key === "then") return undefined;
      if (typeof key === "symbol") return Reflect.get(object, key);
      if (!Object.hasOwn(known, key)) known[key] = stub({});
      return known[key];
    },
  }) as never;
}
