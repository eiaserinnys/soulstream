import { describe, expect, it, vi } from "vitest";

import {
  createApp,
  SessionReviewPolicyError,
  type AdminUsersRouteProvider,
} from "../src/index.js";
import { createAuditRetention } from "../src/audit/audit_retention.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig({ authBearerToken: "service-token" });

describe("admin session review policy routes", () => {
  it("returns readable policy metadata and writes with the authenticated admin email", async () => {
    const provider = makeProvider();
    const app = createApp({ config, adminUsersRoutes: { provider } });
    const get = await app.inject({
      method: "GET",
      url: "/api/admin/settings/session-review-policy",
    });
    expect(get.statusCode).toBe(200);
    const body = get.json();
    expect(body).toMatchObject({
      policy: { sourceAllowlist: ["slack"], version: 2 },
      conditionalRules: [{
        source: "browser",
        condition: "identified_user",
        description: "로그인한 브라우저 요청은 항상 검수합니다.",
      }],
      sourceCatalog: expect.arrayContaining([
        expect.objectContaining({
          source: "external-llm",
          label: "외부 LLM",
          description: "외부 LLM에서 직접 시작한 요청",
        }),
        expect.objectContaining({
          source: "llm",
          label: "공개 연동",
          description: "공개 연동을 통해 시작한 요청",
          automatic: true,
        }),
      ]),
    });
    const userFacingCopy = [
      ...body.conditionalRules.map((rule: { label: string; description: string }) =>
        `${rule.label} ${rule.description}`),
      ...body.sourceCatalog.map((entry: { label: string; description: string }) =>
        `${entry.label} ${entry.description}`),
    ].join(" ");
    expect(userFacingCopy).not.toMatch(/user_id|email|display_name|ingress|MCP|·/);

    const put = await app.inject({
      method: "PUT",
      url: "/api/admin/settings/session-review-policy",
      payload: { sourceAllowlist: ["external-llm", "clipper"], expectedVersion: 2 },
    });
    expect(put.statusCode).toBe(200);
    expect(provider.updateSessionReviewPolicy).toHaveBeenCalledWith({
      sourceAllowlist: ["external-llm", "clipper"],
      expectedVersion: 2,
      updatedBy: "admin@example.com",
    });
    await app.close();
  });

  it("denies both a regular dashboard user and an opaque service bearer", async () => {
    const regular = makeProvider({ isAdminEmail: vi.fn(async () => false) });
    const regularApp = createApp({ config, adminUsersRoutes: { provider: regular } });
    expect((await regularApp.inject({
      method: "PUT",
      url: "/api/admin/settings/session-review-policy",
      payload: { sourceAllowlist: [], expectedVersion: 2 },
    })).statusCode).toBe(403);
    expect(regular.updateSessionReviewPolicy).not.toHaveBeenCalled();
    await regularApp.close();

    const service = makeProvider({ currentEmail: vi.fn(async () => null) });
    const serviceApp = createApp({ config, adminUsersRoutes: { provider: service } });
    expect((await serviceApp.inject({
      method: "PUT",
      url: "/api/admin/settings/session-review-policy",
      headers: { authorization: "Bearer service-token" },
      payload: { sourceAllowlist: [], expectedVersion: 2 },
    })).statusCode).toBe(401);
    expect(service.updateSessionReviewPolicy).not.toHaveBeenCalled();
    await serviceApp.close();
  });

  it("returns 409 CAS and 503 storage failures with actionable error codes", async () => {
    for (const [error, statusCode] of [
      [new SessionReviewPolicyError(
        "SESSION_REVIEW_POLICY_CONFLICT",
        "Reload before saving.",
        409,
      ), 409],
      [new SessionReviewPolicyError(
        "SESSION_REVIEW_POLICY_UNAVAILABLE",
        "Apply database migration 091_system_settings.sql.",
        503,
      ), 503],
    ] as const) {
      const provider = makeProvider({
        updateSessionReviewPolicy: vi.fn(async () => { throw error; }),
      });
      const app = createApp({ config, adminUsersRoutes: { provider } });
      const response = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/session-review-policy",
        payload: { sourceAllowlist: ["slack"], expectedVersion: 1 },
      });
      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({
        detail: { error: { code: error.code, message: error.message } },
      });
      await app.close();
    }
  });
});

function makeProvider(
  overrides: Partial<AdminUsersRouteProvider> = {},
): AdminUsersRouteProvider & { updateSessionReviewPolicy: ReturnType<typeof vi.fn> } {
  const update = vi.fn(async (input: {
    sourceAllowlist: readonly unknown[];
    expectedVersion: number;
    updatedBy: string;
  }) => ({
    key: "session_review_policy" as const,
    sourceAllowlist: input.sourceAllowlist.map(String),
    version: input.expectedVersion + 1,
    updatedAt: "2026-09-14T00:00:01.000Z",
    updatedBy: input.updatedBy,
  }));
  return {
    currentEmail: vi.fn(async () => "admin@example.com"),
    isAdminEmail: vi.fn(async () => true),
    listUsers: vi.fn(async () => []),
    listFolders: vi.fn(async () => []),
    updateUser: vi.fn(),
    deleteUser: vi.fn(),
    canRemoveAdmin: vi.fn(async () => true),
    broadcastAccessChange: vi.fn(),
    getSessionReviewPolicy: vi.fn(async () => ({
      key: "session_review_policy" as const,
      sourceAllowlist: ["slack"],
      version: 2,
      updatedAt: "2026-09-14T00:00:00.000Z",
      updatedBy: "migration:test",
    })),
    updateSessionReviewPolicy: update,
    ...overrides,
  } as AdminUsersRouteProvider & { updateSessionReviewPolicy: ReturnType<typeof vi.fn> };
}

it("restricts audit retention to at least 30 days", async () => {
  const auditRetention = {
    set: vi.fn(async () => {}),
    expire: vi.fn(async () => {}),
    prepare: vi.fn(async () => {}),
  };
  const app = createApp({ config, adminUsersRoutes: { provider: makeProvider({ auditRetention }) } });
  try {
    const update = (days: number) => app.inject({
      method: "PUT", url: "/api/admin/settings/audit-retention", payload: { audit_retention_days: days },
    });
    await app.ready();
    expect(auditRetention.expire).toHaveBeenCalledOnce();
    expect(auditRetention.prepare).toHaveBeenCalledOnce();
    expect((await update(29)).statusCode).toBe(422);
    expect(auditRetention.set).not.toHaveBeenCalled();
    expect((await update(30)).statusCode).toBe(200);
    expect(auditRetention.set).toHaveBeenCalledWith(30, "admin@example.com");
  } finally {
    await app.close();
  }
});

it("becomes ready without waiting for a pending audit expiry", async () => {
  let resolveExpire!: () => void;
  const pendingExpire = new Promise<void>((resolve) => { resolveExpire = resolve; });
  const auditRetention = {
    set: vi.fn(async () => {}),
    expire: vi.fn(() => pendingExpire),
    prepare: vi.fn(async () => {}),
  };
  const app = createApp({ config, adminUsersRoutes: { provider: makeProvider({ auditRetention }) } });
  try {
    const outcome = await Promise.race([
      app.ready().then(() => "ready"),
      new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 2000)),
    ]);
    expect(outcome).toBe("ready");
    expect(auditRetention.expire).toHaveBeenCalledOnce();
    expect(auditRetention.prepare).toHaveBeenCalledOnce();
  } finally {
    resolveExpire();
    await app.ready();
    await app.close();
  }
});

it("keeps startup ready and logs the failure when audit expiry rejects", async () => {
  const failure = new Error("audit expiry failed");
  const auditRetention = {
    set: vi.fn(async () => {}),
    expire: vi.fn(async () => { throw failure; }),
    prepare: vi.fn(async () => {}),
  };
  const app = createApp({ config, adminUsersRoutes: { provider: makeProvider({ auditRetention }) } });
  const errorLog = vi.spyOn(app.log, "error").mockImplementation(() => {});
  try {
    await app.ready();
    expect(auditRetention.expire).toHaveBeenCalledOnce();
    expect(auditRetention.prepare).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(errorLog).toHaveBeenCalledWith({ err: failure }, "Audit expiry failed"));
  } finally {
    errorLog.mockRestore();
    await app.close();
  }
});

it("logs the failure and still expires when audit partition preparation rejects", async () => {
  const failure = new Error("audit partition preparation failed");
  const prepare = vi.fn(async () => { throw failure; });
  const expire = vi.fn(async () => {});
  const auditRetention = { set: vi.fn(async () => {}), expire, prepare };
  const app = createApp({ config, adminUsersRoutes: { provider: makeProvider({ auditRetention }) } });
  const errorLog = vi.spyOn(app.log, "error").mockImplementation(() => {});
  try {
    await app.ready();
    expect(prepare).toHaveBeenCalledOnce();
    expect(expire).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(errorLog).toHaveBeenCalledWith(
      { err: failure },
      "Audit partition preparation failed",
    ));
  } finally {
    errorLog.mockRestore();
    await app.close();
  }
});

it("runs audit partition preparation and expiry again after 24 hours", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const prepare = vi.fn(async () => {});
  const expire = vi.fn(async () => {});
  const auditRetention = { set: vi.fn(async () => {}), expire, prepare };
  const app = createApp({ config, adminUsersRoutes: { provider: makeProvider({ auditRetention }) } });
  try {
    await app.ready();
    expect(prepare).toHaveBeenCalledOnce();
    expect(expire).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(expire).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
    vi.useRealTimers();
  }
});

it("notifies Admin once when audit partition preparation fails and rethrows the original error", async () => {
  const failure = new Error("partition preparation failed");
  const sql = {
    json: (value: unknown) => value,
    begin: async () => { throw failure; },
  } as unknown as LivePostgresSql;
  const notifyAdmin = vi.fn(async () => {});
  const retention = createAuditRetention(
    { resolveSql: async () => sql, close: async () => {} },
    notifyAdmin,
  );
  await expect(retention.prepare()).rejects.toBe(failure);
  expect(notifyAdmin).toHaveBeenCalledOnce();
});

it("keeps the original partition preparation error when the Admin notice fails", async () => {
  const failure = new Error("partition preparation failed");
  const sql = {
    json: (value: unknown) => value,
    begin: async () => { throw failure; },
  } as unknown as LivePostgresSql;
  const notifyAdmin = vi.fn(async () => { throw new Error("notification failed"); });
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const retention = createAuditRetention(
      { resolveSql: async () => sql, close: async () => {} },
      notifyAdmin,
    );
    await expect(retention.prepare()).rejects.toBe(failure);
    expect(notifyAdmin).toHaveBeenCalledOnce();
  } finally {
    errorLog.mockRestore();
  }
});

it("requires admin authorization before reporting unavailable audit retention", async () => {
  const provider = makeProvider();
  const app = createApp({ config, adminUsersRoutes: { provider } });
  try {
    const update = () => app.inject({
      method: "PUT", url: "/api/admin/settings/audit-retention", payload: { audit_retention_days: 30 },
    });
    vi.mocked(provider.isAdminEmail).mockResolvedValueOnce(false);
    expect((await update()).statusCode).toBe(403);
    expect((await update()).statusCode).toBe(503);
  } finally {
    await app.close();
  }
});
