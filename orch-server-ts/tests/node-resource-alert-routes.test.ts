import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerNodeResourceAlertRoutes } from "../src/admin/node_resource_alert_routes.js";
import {
  DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
  NodeResourceAlertSettings,
  type NodeResourceAlertConfig,
} from "../src/settings/node_resource_alert_settings.js";

const URL_PATH = "/api/admin/settings/node-resource-alerts";
const services: NodeResourceAlertSettings[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.close();
});

type Row = {
  value: unknown;
  version: number;
  updated_at: Date;
  updated_by: string;
};

function harness() {
  let row: Row | undefined;
  const sql = Object.assign(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("SELECT")) return row ? [{ ...row }] : [];
    if (query.includes("INSERT")) {
      if (row) return [];
      row = {
        value: args[1],
        version: 1,
        updated_at: new Date("2026-12-30T00:00:00.000Z"),
        updated_by: String(args[2]),
      };
      return [{ ...row }];
    }
    if (query.includes("UPDATE")) {
      if (!row || row.version !== args[3]) return [];
      row = {
        value: args[0],
        version: row.version + 1,
        updated_at: new Date("2026-12-30T00:00:01.000Z"),
        updated_by: String(args[1]),
      };
      return [{ ...row }];
    }
    throw new Error(query);
  }, { json: (value: unknown) => value });
  const service = new NodeResourceAlertSettings(async () => sql as never, vi.fn());
  services.push(service);
  const setRow = (next: Row | undefined) => { row = next; };
  return { service, setRow };
}

function appWith(
  service: NodeResourceAlertSettings,
  options: { admin?: boolean; email?: string | null } = {},
) {
  const app = Fastify();
  registerNodeResourceAlertRoutes(app, {
    service,
    currentEmail: async () => (options.email === undefined ? "admin@example.com" : options.email),
    isAdminEmail: async () => options.admin ?? true,
  });
  return app;
}

describe("node resource alert settings routes", () => {
  it("returns defaults, saves with CAS, and reads the saved settings back", async () => {
    const { service } = harness();
    const app = appWith(service);
    const defaults = await app.inject({ method: "GET", url: URL_PATH });
    expect(defaults.statusCode).toBe(200);
    expect(defaults.json()).toEqual({
      value: DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
      version: 0,
      source: "defaults",
      updatedAt: null,
      updatedBy: null,
    });
    expect(defaults.json().value.cooldownSeconds).toBe(1800);

    const next: NodeResourceAlertConfig = {
      ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
      cooldownSeconds: 900,
      cpu: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.cpu, usagePercentThreshold: 85 },
    };
    const saved = await app.inject({ method: "PUT", url: URL_PATH, payload: { value: next, expectedVersion: 0 } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      value: next,
      version: 1,
      source: "settings",
      updatedAt: "2026-12-30T00:00:00.000Z",
      updatedBy: "admin@example.com",
    });
    expect((await app.inject({ method: "GET", url: URL_PATH })).json()).toEqual(saved.json());
    await app.close();
  });

  it("returns 409 for a stale expectedVersion and 422 for invalid values", async () => {
    const { service } = harness();
    const app = appWith(service);
    const next = { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG, cooldownSeconds: 600 };
    expect((await app.inject({
      method: "PUT", url: URL_PATH, payload: { value: next, expectedVersion: 0 },
    })).statusCode).toBe(200);

    const conflict = await app.inject({
      method: "PUT", url: URL_PATH, payload: { value: next, expectedVersion: 0 },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().detail.error).toMatchObject({ code: "NODE_RESOURCE_ALERTS_CONFLICT" });

    const invalid = await app.inject({
      method: "PUT",
      url: URL_PATH,
      payload: { value: { ...next, cooldownSeconds: 30 }, expectedVersion: 1 },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().detail.error).toMatchObject({
      code: "NODE_RESOURCE_ALERTS_INVALID",
      message: expect.stringContaining("cooldownSeconds"),
    });

    const outOfRange = await app.inject({
      method: "PUT",
      url: URL_PATH,
      payload: {
        value: { ...next, memory: { ...next.memory, minAvailableGib: 2048 } },
        expectedVersion: 1,
      },
    });
    expect(outOfRange.statusCode).toBe(422);
    expect(outOfRange.json().detail.error.code).toBe("NODE_RESOURCE_ALERTS_INVALID");
    await app.close();
  });

  it("blocks non-admin callers", async () => {
    const { service } = harness();
    const regular = appWith(service, { admin: false });
    expect((await regular.inject({ method: "GET", url: URL_PATH })).statusCode).toBe(403);
    expect((await regular.inject({
      method: "PUT", url: URL_PATH, payload: { value: DEFAULT_NODE_RESOURCE_ALERT_CONFIG, expectedVersion: 0 },
    })).statusCode).toBe(403);
    await regular.close();

    const anonymous = appWith(service, { email: null });
    expect((await anonymous.inject({ method: "GET", url: URL_PATH })).statusCode).toBe(401);
    await anonymous.close();
  });

  it("snapshots defaults before loading and when the stored value is invalid", async () => {
    const { service, setRow } = harness();
    expect(service.snapshot()).toEqual(DEFAULT_NODE_RESOURCE_ALERT_CONFIG);
    setRow({ value: { enabled: "nope" }, version: 1, updated_at: new Date(), updated_by: "admin" });
    await service.refresh();
    expect(service.snapshot()).toEqual(DEFAULT_NODE_RESOURCE_ALERT_CONFIG);
  });

  it("fills recovery and lowLoad defaults for legacy stored rows and legacy PUT payloads", async () => {
    const base = DEFAULT_NODE_RESOURCE_ALERT_CONFIG;
    const legacy = {
      enabled: base.enabled,
      cooldownSeconds: 900,
      cpu: { ...base.cpu, usagePercentThreshold: 85 },
      memory: base.memory,
      disk: base.disk,
    };
    const expectedLowLoad = {
      enabled: true,
      cpuMaxUsagePercent: 35,
      memoryMaxUsagePercent: 70,
      diskMaxUsagePercent: 80,
      sustainedSeconds: 300,
      cooldownSeconds: 1800,
    };
    const { service, setRow } = harness();
    setRow({ value: legacy, version: 3, updated_at: new Date("2026-12-29T00:00:00.000Z"), updated_by: "admin" });
    await service.refresh();
    const app = appWith(service);

    const loaded = await app.inject({ method: "GET", url: URL_PATH });
    expect(loaded.statusCode).toBe(200);
    expect(loaded.json()).toMatchObject({
      version: 3,
      source: "settings",
      value: { ...legacy, recovery: { enabled: true }, lowLoad: expectedLowLoad },
    });

    const saved = await app.inject({
      method: "PUT", url: URL_PATH, payload: { value: legacy, expectedVersion: 3 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().version).toBe(4);
    expect(saved.json().value).toEqual({ ...legacy, recovery: { enabled: true }, lowLoad: expectedLowLoad });
    await app.close();
  });

  it("round-trips recovery and lowLoad settings and rejects invalid values with field paths", async () => {
    const { service } = harness();
    const app = appWith(service);
    const next: NodeResourceAlertConfig = {
      ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
      recovery: { enabled: false },
      lowLoad: {
        enabled: false,
        cpuMaxUsagePercent: 25,
        memoryMaxUsagePercent: 65,
        diskMaxUsagePercent: 75,
        sustainedSeconds: 120,
        cooldownSeconds: 600,
      },
    };
    const saved = await app.inject({ method: "PUT", url: URL_PATH, payload: { value: next, expectedVersion: 0 } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().value).toEqual(next);
    expect((await app.inject({ method: "GET", url: URL_PATH })).json().value).toEqual(next);

    const invalidLowLoads: Array<[Record<string, unknown>, string]> = [
      [{ ...next.lowLoad, cpuMaxUsagePercent: 0 }, "lowLoad.cpuMaxUsagePercent"],
      [{ ...next.lowLoad, cpuMaxUsagePercent: 101 }, "lowLoad.cpuMaxUsagePercent"],
      [{ ...next.lowLoad, cooldownSeconds: 30 }, "lowLoad.cooldownSeconds"],
      [{ ...next.lowLoad, sustainedSeconds: 1.5 }, "lowLoad.sustainedSeconds"],
      [{ ...next.lowLoad, extra: true }, "lowLoad"],
    ];
    for (const [lowLoad, fieldPath] of invalidLowLoads) {
      const response = await app.inject({
        method: "PUT",
        url: URL_PATH,
        payload: { value: { ...next, lowLoad }, expectedVersion: 1 },
      });
      expect(response.statusCode).toBe(422);
      expect(response.json().detail.error).toMatchObject({
        code: "NODE_RESOURCE_ALERTS_INVALID",
        message: expect.stringContaining(fieldPath),
      });
    }
    await app.close();
  });
});
