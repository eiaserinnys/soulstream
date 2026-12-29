import { configDefaults, defineConfig } from "vitest/config";
import { postgresVitestOptions } from "../packages/db-schema/scripts/postgres-test-policy.mjs";

const postgres = postgresVitestOptions();

export default defineConfig({
  test: {
    pool: "threads",
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...postgres.exclude],
    passWithNoTests: postgres.passWithNoTests,
    globalSetup: ["../packages/db-schema/scripts/vitest-postgres-global-setup.mjs"],
    setupFiles: ["../soul-server-ts/tests/setup/require_postgres_in_ci.ts"],
    testTimeout: 10000,
    maxWorkers: 2,
    hookTimeout: 10000,
  },
});
