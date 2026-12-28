import { afterEach, expect, it, vi } from "vitest";

import { startTestContainer } from "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import { dockerAvailable } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { provisionTestDatabase } from "./database_test_harness.js";

const { execFileSync } = vi.hoisted(() => {
  vi.resetModules();
  return { execFileSync: vi.fn() };
});

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFileSync,
}));
vi.mock("vitest", async (importOriginal) => ({
  ...await importOriginal<typeof import("vitest")>(),
  inject: vi.fn(),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("rejects an unsafe database name before calling Docker", async () => {
  vi.stubEnv("TEST_DATABASE_URL", undefined);

  await expect(provisionTestDatabase({
    prefix: "lease",
    dockerUser: "lease",
    dockerPassword: "lease",
    dockerDatabase: "lease_db",
  })).rejects.toThrow("unsafe TEST_DATABASE_URL database name: lease_db");
  expect(execFileSync).not.toHaveBeenCalled();
});

it("accepts Docker after a timed-out availability check", () => {
  execFileSync
    .mockImplementationOnce(() => { throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }); })
    .mockReturnValueOnce(Buffer.alloc(0));

  expect(dockerAvailable()).toBe(true);
  expect(execFileSync).toHaveBeenCalledTimes(2);
  expect(execFileSync).toHaveBeenLastCalledWith("docker", ["info"], {
    stdio: "ignore",
    timeout: 5_000,
  });
});

it("fails on a missing Docker executable without retrying", () => {
  execFileSync.mockImplementationOnce(() => {
    throw Object.assign(new Error("missing executable"), { code: "ENOENT" });
  });

  expect(() => startTestContainer({ image: "postgres:16-alpine", containerPort: 5432 }))
    .toThrow("PostgreSQL tests require TEST_DATABASE_URL or a running Docker daemon; set TEST_DATABASE_URL or start Docker.");
  expect(execFileSync).toHaveBeenCalledTimes(1);
});
