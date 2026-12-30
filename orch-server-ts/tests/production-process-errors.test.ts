import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const productionProcessErrorsUrl = new URL("../src/runtime/production_process_errors.ts", import.meta.url).href;

function childScript(body: string): string {
  return `
    import { installProductionProcessErrorHandlers } from ${JSON.stringify(productionProcessErrorsUrl)};
    installProductionProcessErrorHandlers();
    ${body}
  `;
}

describe("production process error policy", () => {
  it("logs a stray rejection and keeps the orchestrator process alive", async () => {
    const result = await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        childScript(`
          Promise.reject(new Error("stray rejection"));
          setTimeout(() => console.log("PROCESS_STILL_ALIVE"), 20);
        `),
      ],
      { cwd: new URL("..", import.meta.url).pathname },
    );

    expect(result.stdout).toContain("PROCESS_STILL_ALIVE");
    expect(result.stderr).toContain("orchestrator.unhandled_rejection");
    expect(result.stderr).toContain("stray rejection");
  }, 20_000);

  it("logs an uncaught exception but preserves Node's fatal exit policy", async () => {
    let failure: { code?: number; stderr?: string } | undefined;
    try {
      await execFileAsync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "--eval",
          childScript(`
            setTimeout(() => { throw new Error("corrupted state"); }, 0);
          `),
        ],
        { cwd: new URL("..", import.meta.url).pathname },
      );
    } catch (error) {
      failure = error as { code?: number; stderr?: string };
    }

    expect(failure?.code).toBe(1);
    expect(failure?.stderr).toContain("orchestrator.uncaught_exception");
    expect(failure?.stderr).toContain("corrupted state");
  }, 20_000);

  it("keeps the production entrypoint wired to the lightweight handler module", () => {
    const source = readFileSync(new URL("../src/production_main.ts", import.meta.url), "utf8");
    expect(source).toMatch(/export\s*\{\s*installProductionProcessErrorHandlers\s*\}\s*from\s*["']\.\/runtime\/production_process_errors\.js["']/);
    expect(source).toMatch(/if\s*\(\s*isDirectEntrypoint\(\)\s*\)\s*\{[^}]*\binstallProductionProcessErrorHandlers\(\);/);
  });
});
