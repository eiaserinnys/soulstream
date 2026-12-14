// Run from the repository root with node orch-server-ts/tests/legacy-cutover/run.mjs.
// Keep old route code out of the application and use the exact schema at 020.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
const base = "227f0bb077ce774abbae9a9ab715bed39d1dccff";
const source = (path) =>
  execFileSync("git", ["show", base + ":" + path], { encoding: "utf8" });
const testRoot = fileURLToPath(new URL("../", import.meta.url));
const dir = mkdtempSync(join(testRoot, "cutover-"));
try {
  for (const path of [
    "admin/admin_users_routes",
    "runtime/live_admin_users_route_provider",
  ]) {
    const code = source("orch-server-ts/src/" + path + ".ts")
      .replaceAll('"../admin/admin_users_routes.js"', '"./legacy-admin.js"')
      .replaceAll('"../', '"../../src/')
      .replaceAll('"./', '"../../src/' + path.split("/")[0] + "/")
      .replace('"../../src/runtime/legacy-admin.js"', '"./legacy-admin.js"');
    writeFileSync(
      join(
        dir,
        path.startsWith("admin") ? "legacy-admin.ts" : "legacy-provider.ts",
      ),
      code,
    );
  }
  writeFileSync(
    join(dir, "020.sql"),
    source("packages/db-schema/sql/schema.sql"),
  );
  const test = join(dir, "legacy.postgres.test.ts");
  writeFileSync(test, readFileSync(new URL("./proof.ts.in", import.meta.url)));
  execFileSync(
    "corepack",
    [
      "pnpm",
      "--dir",
      "orch-server-ts",
      "exec",
      "vitest",
      "run",
      "tests/" + relative(testRoot, test),
      "--maxWorkers=1",
      "--minWorkers=1",
    ],
    { stdio: "inherit" },
  );
} finally {
  rmSync(dir, { recursive: true });
}
