import { configDefaults, defineConfig } from "vitest/config";
import { postgresVitestOptions } from "../packages/db-schema/scripts/postgres-test-policy.mjs";

const postgres = postgresVitestOptions();

// soul-ui/vitest.config.ts 패턴 기반 (environment: node, include *.test.ts).
export default defineConfig({
  test: {
    pool: "forks",
    poolOptions: { forks: { execArgv: ["--max-old-space-size=1536"] } },
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...postgres.exclude],
    passWithNoTests: postgres.passWithNoTests,
    globalSetup: ["tests/setup/postgres_global_container.ts"],
    setupFiles: ["tests/setup/temp_dir_cleanup.ts", "tests/setup/require_postgres_in_ci.ts"],
    testTimeout: 10000,
    maxWorkers: 2,
    // 공유 시험 DB에서 DROP DATABASE가 체크포인트를 기다려 집 PC에서 49초까지 걸렸다(카드 #2541).
    hookTimeout: 180_000,
  },
});
