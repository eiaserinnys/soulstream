import { isPostgresTestFile } from "./postgres-test-policy.mjs";

export const postgresSelectionPlugin = {
  name: "postgres-test-selection",
  configureVitest({ vitest, project }) {
    // Register independently of the output reporters selected on the CLI.
    vitest.config.reporters.push({
      onTestRunStart(specifications) {
        // Vitest has applied its file filters and exclusions at this point.
        const includesPostgresTests = specifications.some(
          (spec) => spec.project === project && spec.pool !== "typescript" && isPostgresTestFile(spec.moduleId),
        );
        project.provide("includesPostgresTests", includesPostgresTests);
      },
    });
  },
};
