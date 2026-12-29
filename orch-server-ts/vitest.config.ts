import { configDefaults, defineConfig } from "vitest/config";
import { postgresVitestOptions } from "../packages/db-schema/scripts/postgres-test-policy.mjs";
import { postgresSelectionPlugin } from "../packages/db-schema/scripts/vitest-postgres-selection-plugin.mjs";

const postgres = postgresVitestOptions();
// Review each entry for mocks, global writes, fake timers and shared mutable state.
const pureUnit = ["tests/account-scope.test.ts", "tests/model-preset-fallbacks-policy.test.ts"];

export default defineConfig({
  // Vitest 3 applies CLI --exclude to the root only. Preserve CI filters in both projects.
  plugins: [{
    name: "inherit-test-exclusions",
    configureVitest({ vitest, project }) {
      if (project.config !== vitest.config) project.config.exclude.push(...vitest.config.exclude);
    },
  }],
  test: {
    pool: "threads",
    environment: "node",
    isolate: true,
    exclude: [...configDefaults.exclude, ...postgres.exclude],
    projects: [
      {
        extends: true,
        test: { name: "pure-unit", include: pureUnit, isolate: false },
      },
      {
        extends: true,
        plugins: [postgresSelectionPlugin],
        test: {
          name: "isolated",
          include: ["tests/**/*.test.ts"],
          exclude: pureUnit,
          globalSetup: ["../packages/db-schema/scripts/vitest-postgres-global-setup.mjs"],
          setupFiles: ["../soul-server-ts/tests/setup/require_postgres_in_ci.ts"],
        },
      },
    ],
    passWithNoTests: postgres.passWithNoTests,
    testTimeout: 10000,
    maxWorkers: 2,
    hookTimeout: 10000,
  },
});
