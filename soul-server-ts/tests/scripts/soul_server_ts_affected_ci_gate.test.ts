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
        jobs: ["soul-server-ts", "upgrade-worker-windows", "runner-kernel-lock-windows"],
      },
      {
        name: "workspace-validation.yml",
        jobs: ["dashboard-review-e2e", "workspace-tests", "workspace-validation"],
      },
    ]);

    const reviewJob = selected[1]?.workflow.jobs["dashboard-review-e2e"];
    expect(reviewJob.strategy.matrix.include.map((entry: { config: string }) => entry.config)).toEqual([
      "playwright.components.config.ts", "playwright.card-view-qa.config.ts",
    ]);
    expect(reviewJob.steps.map((step: { run?: string }) => step.run ?? "").join("\n"))
      .toContain("playwright test --config ${{ matrix.config }} --workers=1");

    const job = selected[0]?.workflow.jobs["soul-server-ts"];
    expect(job).toBeDefined();
    const commands = job.steps
      .map((step: { run?: string }) => step.run ?? "")
      .join("\n");
    expect(commands).toContain("corepack pnpm --dir soul-server-ts typecheck");

    const generalTestsStep = job.steps.find(
      (step: { name?: string }) => step.name === "Test soul-server-ts",
    );
    expect(generalTestsStep?.run).toContain(
      "corepack pnpm --dir soul-server-ts exec vitest run --minWorkers=1 --maxWorkers=2",
    );
    expect(generalTestsStep?.run).toContain(
      "--exclude 'tests/runner/*_full_slice_postgres.test.ts'",
    );

    const fullSliceStep = job.steps.find(
      (step: { name?: string }) => step.name === "Test PostgreSQL full slices sequentially",
    );
    expect(fullSliceStep?.run).toContain(
      "corepack pnpm --dir soul-server-ts exec vitest run",
    );
    expect(fullSliceStep?.run).toContain(
      "--minWorkers=1 --maxWorkers=1 --no-file-parallelism",
    );

    expect(job.services.postgres.image).toBe("postgres:16-alpine");
    const sharedStep = job.steps.find(
      (step: { name?: string }) => step.name === "Test PostgreSQL MCP roundtrips against a shared database",
    );
    expect(sharedStep.env.TEST_DATABASE_URL).toContain("shared_test_db");
    for (const name of ["board-roundtrip", "board-notification-integrity", "page-roundtrip", "card-roundtrip", "folder-object-roundtrip", "pages-contract-parity"]) {
      expect(sharedStep.run).toContain(`tests/mcp/${name}.postgres.integration.test.ts`);
    }
    expect(sharedStep.run).toContain("--minWorkers=1 --maxWorkers=2");
    expect(sharedStep.run).not.toContain("--no-file-parallelism");

    const oauthStep = job.steps.find(
      (step: { name?: string }) => step.name === "Test OAuth with shared PostgreSQL schemas and repeat",
    );
    expect(oauthStep.env.TEST_DATABASE_URL).toBe(sharedStep.env.TEST_DATABASE_URL);
    expect(oauthStep.run.match(/tests\/oauth\/oauth-flow\.postgres\.test\.ts/g)).toHaveLength(2);
    expect(oauthStep.run).toContain("tests/mcp-baselines/board-roundtrip.postgres.integration.test.ts");
    expect(oauthStep.run).toContain("tests/page/page-repository.postgres.integration.test.ts");
    expect(oauthStep.run).toContain("--maxWorkers=2");
    expect(oauthStep.run).toContain('exit "$result"');
    expect(oauthStep.run.match(/tests\/scripts\/release_executor_postgres_review\.postgres\.test\.ts/g)).toHaveLength(2);

    const expectedFullSliceFiles = readdirSync(runnerTestsDirectory)
      .filter((name) => name.endsWith("_full_slice_postgres.test.ts"))
      .map((name) => `tests/runner/${name}`)
      .sort();
    const selectedFullSliceFiles = Array.from(
      fullSliceStep?.run?.matchAll(/tests\/runner\/[\w-]+_full_slice_postgres\.test\.ts/g) ?? [],
      ([path]) => path,
    ).sort();
    expect(selectedFullSliceFiles).toEqual(expectedFullSliceFiles);

    const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
    expect(packageJson.scripts.typecheck).toBe("tsc -p tsconfig.typecheck.json");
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
        "soul-server-ts.yml",
        "test-install.yml",
        "workspace-validation.yml",
      ]);
  });
});
