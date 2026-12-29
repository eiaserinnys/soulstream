import { configDefaults, defineConfig, type Plugin } from "vitest/config";
import { postgresVitestOptions } from "../packages/db-schema/scripts/postgres-test-policy.mjs";
import { postgresSelectionPlugin } from "../packages/db-schema/scripts/vitest-postgres-selection-plugin.mjs";

const postgres = postgresVitestOptions();
// Review each entry for mocks, global writes, fake timers and shared mutable state.
const pureUnit = ["tests/account-scope.test.ts", "tests/model-preset-fallbacks-policy.test.ts"];

// Share settings directly. Vitest's extends: true reloads this file and probes Docker per project.
const shared = {
  pool: "threads",
  environment: "node",
  testTimeout: 10000,
  hookTimeout: 10000,
} as const;

// Vitest 3 applies CLI --exclude to the root only. Preserve its resolved filters in both projects.
const inheritExclusions: Plugin = {
  name: "inherit-test-exclusions",
  configureVitest({ vitest, project }) {
    project.config.exclude = [...vitest.config.exclude, ...project.config.exclude];
  },
};

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ...postgres.exclude],
    projects: [
      {
        plugins: [inheritExclusions],
        test: { ...shared, name: "pure-unit", include: pureUnit, isolate: false },
      },
      {
        plugins: [inheritExclusions, postgresSelectionPlugin],
        test: {
          ...shared,
          name: "isolated",
          isolate: true,
          include: ["tests/**/*.test.ts"],
          exclude: pureUnit,
          globalSetup: ["../packages/db-schema/scripts/vitest-postgres-global-setup.mjs"],
          setupFiles: ["../soul-server-ts/tests/setup/require_postgres_in_ci.ts"],
        },
      },
    ],
    passWithNoTests: postgres.passWithNoTests,
    maxWorkers: 2,
  },
});
