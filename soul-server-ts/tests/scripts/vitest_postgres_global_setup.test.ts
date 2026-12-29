import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const servers = [
  ["orch-server-ts", "tests/oauth/oauth-access-scope.test.ts", "tests/oauth/oauth-flow.postgres.test.ts"],
  ["soul-server-ts", "tests/scripts/postgres_test_policy.test.ts", "tests/scripts/database_test_harness.postgres.test.ts"],
] as const;

function runVitest(server: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const cwd = join(root, server);
  const result = spawnSync(process.execPath, [
    join(cwd, "node_modules/vitest/vitest.mjs"), "run", "--reporter=dot", ...args,
  ], { cwd, env: { ...process.env, CI: "true", ...env }, encoding: "utf8", timeout: 20_000 });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

it.each(servers)("%s ignores an invalid database URL for a unit-only filter", (server, unit) => {
  const result = runVitest(server, { TEST_DATABASE_URL: "invalid" }, unit);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toMatch(/1 passed/);
}, 25_000);

it.each(servers)("%s still rejects an invalid database URL for a PG file", (server, _unit, pg) => {
  const result = runVitest(server, { TEST_DATABASE_URL: "invalid" }, pg);
  expect(result.status, result.output).toBe(1);
  expect(result.output).toMatch(/Invalid URL/);
}, 25_000);

it.skipIf(process.platform === "win32").each(servers)(
  "%s does not start Docker when the PG file is excluded", (server, unit, pg) => {
    const bin = mkdtempSync(join(tmpdir(), "vitest-postgres-docker-"));
    const log = join(bin, "calls");
    try {
      writeFileSync(join(bin, "docker"), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$DOCKER_CALL_LOG"\n[ "$1" = info ]\n', { mode: 0o700 });
      const result = runVitest(server, {
        PATH: bin + delimiter + process.env.PATH,
        DOCKER_CALL_LOG: log,
        TEST_DATABASE_URL: "",
      }, unit, pg, "--exclude", "**/*.postgres.test.ts");
      expect(result.status, result.output).toBe(0);
      expect(result.output).toMatch(/1 passed/);
      expect(readFileSync(log, "utf8")).toBe("info\n");
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  },
  25_000,
);
