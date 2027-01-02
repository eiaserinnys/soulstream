import { readFileSync, readdirSync } from "node:fs";
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflowsDirectory = fileURLToPath(new URL(
  "../../../.github/workflows/",
  import.meta.url,
));
const packagePath = fileURLToPath(new URL("../../package.json", import.meta.url));
const runnerTestsDirectory = fileURLToPath(new URL("../runner/", import.meta.url));
const vitestConfigPath = fileURLToPath(new URL("../../vitest.config.ts", import.meta.url));

const laneQChangedPaths = [
  "soul-server-ts/src/runtime/claude_runtime_startup_recovery.ts",
  "soul-server-ts/src/task/queued_delivery_transcript_recovery.ts",
  "soul-server-ts/tests/runtime/claude_runtime_startup_recovery.test.ts",
  "soul-server-ts/tests/task/queued_delivery_transcript_finite_recovery.test.ts",
  "soul-server-ts/tests/task/queued_delivery_transcript_rolling_contract.test.ts",
];

const laneQCausalTests = [
  "tests/runtime/claude_runtime_startup_recovery.test.ts",
  "tests/task/queued_delivery_transcript_finite_recovery.test.ts",
];

function matchesOrderedPathFilter(path: string, patterns: string[]): boolean {
  let selected = false;
  for (const rawPattern of patterns) {
    const excluded = rawPattern.startsWith("!");
    const pattern = excluded ? rawPattern.slice(1) : rawPattern;
    if (matchesGlob(path, pattern)) selected = !excluded;
  }
  return selected;
}

function selectedPullRequestWorkflows(changedPaths: string[]) {
  return readdirSync(workflowsDirectory)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map((name) => ({
      name,
      workflow: parse(readFileSync(`${workflowsDirectory}/${name}`, "utf8")),
    }))
    .filter(({ workflow }) => {
      const patterns = workflow.on?.pull_request?.paths;
      return Array.isArray(patterns) && changedPaths.some((path) =>
        matchesOrderedPathFilter(path, patterns)
      );
    });
}

describe("soul-server-ts affected CI gate", () => {
  it("routes migration contracts and lab test assets through pull-request CI", () => {
    const databaseWorkflows = selectedPullRequestWorkflows([
      "packages/db-schema/sql/migrations/001_baseline.sql",
    ]);
    const databaseWorkflow = databaseWorkflows.find(
      ({ name }) => name === "test-install.yml",
    );
    expect(databaseWorkflow?.workflow.jobs).toHaveProperty("database-release-postgres");
    const databaseCommands = databaseWorkflow?.workflow.jobs["database-release-postgres"].steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(databaseCommands).toContain("tests/scripts/migration_runner.postgres.test.ts");

    const labWorkflows = selectedPullRequestWorkflows([
      "scripts/lab-node/fault-acquire-application-evidence.test.mjs",
    ]);
    const labWorkflow = labWorkflows.find(({ name }) => name === "lab-harness-verdict.yml");
    expect(labWorkflow?.workflow.jobs).toHaveProperty("verdict-self-proof");
    const labCommands = labWorkflow?.workflow.jobs["verdict-self-proof"].steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    for (const test of [
      "fault-acquire-application-evidence.test.mjs",
      "fault-activate-rollback-lifecycle-red.test.mjs",
      "fault-activate-rollback.test.mjs",
      "fault-h2-product-mutation.test.mjs",
      "fault-harness.test.mjs",
      "fault-harness-registration.test.mjs",
      "fault-harness-suite.test.mjs",
      "fault-harness-verdict.test.mjs",
      "fault-harness-contracts.test.mjs",
      "fault-transparency-oracle.test.mjs",
      "lab-node.test.mjs",
    ]) {
      expect(labCommands).toContain(test);
    }
  });

  it("selects the affected job and runs typecheck plus the broad causal test slice", () => {
    const selected = selectedPullRequestWorkflows(laneQChangedPaths);
    expect(selected.map(({ name, workflow }) => ({
      name,
      jobs: Object.keys(workflow.jobs),
    }))).toEqual([
      {
        name: "soul-server-ts.yml",
        jobs: [
          "soul-server-ts-checks",
          "soul-server-ts-postgres",
          "soul-server-ts-full-slice",
          "soul-server-ts-unit",
          "soul-server-ts",
          "upgrade-worker-windows",
          "runner-kernel-lock-windows",
        ],
      },
      {
        name: "workspace-validation.yml",
        jobs: [
          "changes",
          "dashboard-review-e2e",
          "workspace-postgres-tests",
          "workspace-tests",
          "workspace-validation",
          "dashboard-smoke",
        ],
      },
    ]);

    const workspace = selected[1]!.workflow.jobs;
    expect(workspace.changes.outputs).toEqual({
      dashboard: "${{ steps.paths.outputs.dashboard }}",
      postgres: "${{ steps.paths.outputs.postgres }}",
    });
    for (const [job, lane] of Object.entries({
      "dashboard-review-e2e": "dashboard", "dashboard-smoke": "dashboard", "workspace-postgres-tests": "postgres",
    })) {
      expect(workspace[job].needs).toBe("changes");
      expect(workspace[job].if).toBe("${{ !cancelled() && needs.changes.outputs." + lane + " != 'false' }}");
    }
    const reviewJob = selected[1]?.workflow.jobs["dashboard-review-e2e"];
    expect(reviewJob.strategy.matrix.include.map((entry: { config: string }) => entry.config)).toEqual([
      "playwright.components.config.ts", "playwright.card-view-qa.config.ts",
    ]);
    expect(reviewJob.steps.map((step: { run?: string }) => step.run ?? "").join("\n"))
      .toContain("playwright test --config ${{ matrix.config }} --workers=${{ matrix.suite == 'components-review' && 3 || 1 }}");

    const workspacePostgresJob = selected[1]?.workflow.jobs["workspace-postgres-tests"];
    expect(workspacePostgresJob.services.postgres).toMatchObject({
      image: "postgres:17-alpine",
      options: expect.stringContaining("--tmpfs /var/lib/postgresql/data:rw,size=512m --memory=1g"),
      command: expect.stringContaining("-c fsync=off"),
      env: {
        POSTGRES_USER: "shared_test",
        POSTGRES_PASSWORD: "shared_test",
        POSTGRES_DB: "shared_test_db",
      },
    });
    expect(workspacePostgresJob.strategy["fail-fast"]).toBe(false);
    expect(workspacePostgresJob.strategy.matrix.shard)
      .toEqual(["1/6", "2/6", "3/6", "4/6", "5/6", "6/6"]);
    const workspacePostgresStep = workspacePostgresJob.steps.find(
      (step: { env?: { TEST_DATABASE_URL?: string } }) => step.env?.TEST_DATABASE_URL,
    );
    expect(workspacePostgresStep?.env?.TEST_DATABASE_URL)
      .toBe("postgresql://shared_test:shared_test@127.0.0.1:5432/shared_test_db");
    expect(workspacePostgresStep?.env?.SOULSTREAM_TEST_PG_EPHEMERAL).toBe("1");
    expect(workspacePostgresStep?.run).toContain("--minWorkers=1 --maxWorkers=3");
    expect(workspacePostgresStep?.run).not.toContain("--no-file-parallelism");

    const workspaceTestsJob = selected[1]?.workflow.jobs["workspace-tests"];
    expect(workspaceTestsJob.strategy.matrix.include
      .filter((entry: { package?: string }) => entry.package === "orch-server-ts")
      .map((entry: { name: string; shard?: string }) => ({
        name: entry.name,
        shard: entry.shard,
      }))).toEqual([
      { name: "orch-server-ts unit tests (1/2)", shard: "1/2" },
      { name: "orch-server-ts unit tests (2/2)", shard: "2/2" },
    ]);
    const workspaceTestsCommands = workspaceTestsJob.steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(workspaceTestsCommands).toContain("--shard=${{ matrix.shard }}");

    const workflow = selected[0]?.workflow;
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on.push.paths).toEqual(expect.arrayContaining([
      "soul-app/src/**",
      "soul-app/targets/**",
      "soul-desktop/src/**",
      "unified-dashboard/client/**",
      "chrome-extension/src/**",
    ]));
    expect(matchesOrderedPathFilter("docs/README.md", workflow.on.push.paths)).toBe(false);
    expect(workflow.on).not.toHaveProperty("merge_group");

    const jobs = workflow.jobs;
    expect(jobs).toBeDefined();

    const checksJob = jobs!["soul-server-ts-checks"];
    expect(checksJob["runs-on"]).toBe("ubuntu-latest");
    expect(checksJob.outputs.full_slice).toBe("${{ steps.paths.outputs.full_slice }}");
    expect(checksJob.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({
        uses: expect.stringMatching(/^actions\/checkout@/),
        with: expect.objectContaining({ "fetch-depth": 2 }),
      }),
      expect.objectContaining({ name: "Check full-slice inputs", id: "paths" }),
    ]));
    const checkCommands = checksJob.steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(checkCommands).toContain("corepack pnpm --dir soul-server-ts typecheck");
    expect(checkCommands).toContain("corepack pnpm --dir packages/mcp-contract test");
    expect(checkCommands).toContain("corepack pnpm --dir soul-server-ts typecheck:contracts");
    expect(checkCommands).toContain(
      "corepack pnpm --dir soul-server-ts exec vitest run tests/mcp/scripted-worker-driver.test.ts --minWorkers=1 --maxWorkers=1",
    );

    const unitJob = jobs!["soul-server-ts-unit"];
    expect(unitJob.strategy["fail-fast"]).toBe(false);
    expect(unitJob.strategy.matrix.shard).toEqual(["1/3", "2/3", "3/3"]);
    const generalTestsStep = unitJob.steps.find(
      (step: { name?: string }) => step.name === "Test soul-server-ts",
    );
    expect(generalTestsStep?.run).toContain(
      "corepack pnpm --dir soul-server-ts exec vitest run --shard=${{ matrix.shard }} --minWorkers=1 --maxWorkers=4",
    );
    expect(generalTestsStep?.run).toContain(
      "--exclude 'tests/runner/*_full_slice_postgres.test.ts'",
    );
    expect(generalTestsStep?.run).toContain(
      "--exclude 'tests/mcp/scripted-worker-driver.test.ts'",
    );

    const fullSliceJob = jobs!["soul-server-ts-full-slice"];
    expect(fullSliceJob.needs).toContain("soul-server-ts-checks");
    expect(fullSliceJob.services.postgres.image).toBe("postgres:17-alpine");
    const fullSliceStep = fullSliceJob.steps.find(
      (step: { name?: string }) => step.name === "Test PostgreSQL full slices in parallel",
    );
    expect(fullSliceStep?.run).toContain(
      "corepack pnpm --dir soul-server-ts exec vitest run",
    );
    expect(fullSliceStep?.run).toContain(
      "--minWorkers=1 --maxWorkers=3",
    );
    expect(fullSliceStep.run).not.toContain("--no-file-parallelism");
    expect(fullSliceJob.if).toContain("needs.soul-server-ts-checks.outputs.full_slice");
    const uploadStep = fullSliceJob.steps.find(
      (step: { name?: string }) => step.name === "Upload full-slice failure logs",
    );
    expect(uploadStep?.if).toBe("failure()");
    expect(uploadStep?.uses).toBe(
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
    );

    const expectedFullSliceFiles = readdirSync(runnerTestsDirectory)
      .filter((name) => name.endsWith("_full_slice_postgres.test.ts"))
      .map((name) => `tests/runner/${name}`)
      .sort();
    const selectedFullSliceFiles = Array.from(
      fullSliceStep?.run?.matchAll(/tests\/runner\/[\w-]+_full_slice_postgres\.test\.ts/g) ?? [],
      ([path]) => path,
    ).sort();
    expect(selectedFullSliceFiles).toEqual(expectedFullSliceFiles);

    const postgresJob = jobs!["soul-server-ts-postgres"];
    expect(postgresJob.services.postgres.image).toBe("postgres:17-alpine");
    const sharedStep = postgresJob.steps.find(
      (step: { name?: string }) => step.name === "Test PostgreSQL MCP roundtrips against a shared database",
    );
    expect(sharedStep.env.TEST_DATABASE_URL).toContain("shared_test_db");
    for (const name of ["board-roundtrip", "board-notification-integrity", "page-roundtrip", "card-roundtrip", "folder-object-roundtrip", "pages-contract-parity"]) {
      expect(sharedStep.run).toContain(`tests/mcp/${name}.postgres.integration.test.ts`);
    }
    expect(sharedStep.run).toContain("--minWorkers=1 --maxWorkers=3");
    expect(sharedStep.run).not.toContain("--no-file-parallelism");

    const oauthStep = postgresJob.steps.find(
      (step: { name?: string }) => step.name === "Test OAuth with shared PostgreSQL schemas and repeat",
    );
    expect(oauthStep.env.TEST_DATABASE_URL).toBe(sharedStep.env.TEST_DATABASE_URL);
    expect(oauthStep.run.match(/tests\/oauth\/oauth-flow\.postgres\.test\.ts/g)).toHaveLength(2);
    for (const file of [
      "tests/oauth/oauth-flow.postgres.test.ts",
      "tests/runtime_config_import.postgres.test.ts",
      "tests/mcp-baselines/board-roundtrip.postgres.integration.test.ts",
      "tests/page/page-repository.postgres.integration.test.ts",
      "tests/handover-postgres-terminate.postgres.test.ts",
      "tests/event-ingress-delivery-latency.postgres.test.ts",
      "tests/session-statistics-subagent-usage.postgres.test.ts",
      "tests/mcp-central-store.postgres.test.ts",
    ]) {
      expect(oauthStep.run).toContain(file);
    }
    expect(oauthStep.run).toContain("--maxWorkers=3");
    expect(oauthStep.run).toContain('exit "$result"');
    expect(oauthStep.run.match(/tests\/scripts\/release_executor_postgres_review\.postgres\.test\.ts/g)).toHaveLength(2);

    const aggregateJob = jobs!["soul-server-ts"];
    expect(aggregateJob.needs).toEqual([
      "soul-server-ts-checks",
      "soul-server-ts-postgres",
      "soul-server-ts-full-slice",
      "soul-server-ts-unit",
    ]);
    expect(aggregateJob.if).toBe("always()");
    const aggregateCommands = aggregateJob.steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(aggregateCommands).toContain("needs.soul-server-ts-checks.result");
    expect(aggregateCommands).toContain("needs.soul-server-ts-postgres.result");
    const expectedFullSliceResult =
      "${{ github.event_name == 'pull_request' && " +
      "needs.soul-server-ts-checks.outputs.full_slice == 'false' && 'skipped' || 'success' }}";
    expect(aggregateCommands).toContain(
      `[ "\${{ needs.soul-server-ts-full-slice.result }}" != "${expectedFullSliceResult}" ] ||`,
    );
    expect(aggregateCommands).toContain("needs.soul-server-ts-unit.result");
    expect(aggregateCommands).toContain("exit 1");
    expect(aggregateJob.steps.some(
      (step: { uses?: string }) => step.uses?.startsWith("actions/setup-node@"),
    )).toBe(false);

    const upgradeWorkerCommands = jobs!["upgrade-worker-windows"].steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(upgradeWorkerCommands).toContain(
      "corepack pnpm --dir soul-server-ts exec vitest run tests/mcp/scripted-worker-driver.test.ts --minWorkers=1 --maxWorkers=1",
    );
    const kernelLockCommands = jobs!["runner-kernel-lock-windows"].steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(kernelLockCommands).toContain("tests/runner/runner_kernel_lock.test.ts");
    expect(kernelLockCommands).toContain("tests/runner/runner_writer_lock_liveness.test.ts");

    const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
    expect(packageJson.scripts.typecheck).toBe("node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc -p tsconfig.typecheck.json");
    expect(packageJson.scripts.test).toBe("vitest run --maxWorkers=2");

    const broadTestInclude = "tests/**/*.test.ts";
    expect(readFileSync(vitestConfigPath, "utf8"))
      .toContain(`include: ["${broadTestInclude}"]`);
    for (const causalTest of laneQCausalTests) {
      expect(matchesGlob(causalTest, broadTestInclude)).toBe(true);
    }
  });

  it("selects each install workflow when the workspace build policy changes", () => {
    expect(selectedPullRequestWorkflows(["pnpm-workspace.yaml"]).map(({ name }) => name))
      .toEqual([
        "soul-app.yml",
        "soul-server-ts.yml",
        "test-install.yml",
        "workspace-validation.yml",
      ]);
  });
});
