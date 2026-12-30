import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isPostgresTestFile } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const harness = /(?:postgres-test-container|isolated_postgres_harness|full_schema_postgres_harness|postgres_test_harness|database_test_harness|board_yjs_postgres_harness|page_postgres_harness|report-timeline-postgres-database|board-roundtrip-harness|test-database-lease)/;
const exemptions: Record<string, string> = {
  "soul-server-ts/tests/scripts/database_test_harness.test.ts": "Checks harness validation and Docker probes with mocks without opening a database.",
  "soul-server-ts/tests/scripts/postgres_test_container.test.ts": "Mocks Docker to test the container helper without opening a database.",
  "soul-server-ts/tests/scripts/release_executor_ci_contract.test.ts": "Reads workflow and source text without opening a database.",
  "soul-server-ts/tests/scripts/postgres_test_filename_contract.test.ts": "Checks a synthetic import string without opening a database.",
};
const containerExemptions: Record<string, string> = {
  "orch-server-ts/tests/archive-transfer.postgres.test.ts": "Skips the MinIO round trip locally through canRunMinio when Docker and ARCHIVE_TEST_S3_ENDPOINT are unavailable.",
};

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? files(path) : entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

function violations(entries: Array<{ path: string; source: string }>): string[] {
  return entries.filter(({ path, source }) => {
    const imports = [...source.matchAll(/\bfrom\s*["']([^"']+)["']/g)];
    return imports.some(([, target]) => harness.test(target!)) && !exemptions[path] && !isPostgresTestFile(path);
  }).map(({ path }) => path).sort();
}

const importFrom = /\bfrom\s*["']([^"']+)["']/g;

function localImportTarget(file: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(file), specifier);
  const extension = extname(base);
  const candidates = [base];
  if ([".js", ".jsx", ".mjs", ".cjs"].includes(extension)) {
    const stem = base.slice(0, -extension.length);
    candidates.push(...[".ts", ".tsx", ".mts", ".mjs"].map((suffix) => stem + suffix));
  } else if (!extension) {
    candidates.push(...[".ts", ".tsx", ".mts", ".mjs", ".js"].map((suffix) => base + suffix));
  }
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

function startsContainerWithoutDatabase(source: string): boolean {
  return [...source.matchAll(importFrom)].some(([, target]) => /postgres-test-container/.test(target!))
    && !source.includes("TEST_DATABASE_URL");
}

function containerWithoutExternalDatabase(entries: Array<{ path: string; source: string }>): string[] {
  const sources = new Map(entries.map(({ path, source }) => [resolve(root, path), source]));
  const texts = new Map<string, string | undefined>();
  const read = (file: string): string | undefined => {
    if (!texts.has(file)) {
      texts.set(file, sources.get(file) ?? (existsSync(file) && statSync(file).isFile() ? readFileSync(file, "utf8") : undefined));
    }
    return texts.get(file);
  };
  const edges = new Map<string, string[]>();
  const pending = entries.map(({ path }) => resolve(root, path));
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (edges.has(file)) continue;
    const source = read(file);
    const targets = source === undefined ? [] : [...source.matchAll(importFrom)]
      .map(([, target]) => localImportTarget(file, target!))
      .filter((target): target is string => target !== undefined);
    edges.set(file, targets);
    for (const target of targets) if (!edges.has(target)) pending.push(target);
  }
  const reaching = new Set<string>();
  const reverse = new Map<string, string[]>();
  for (const [file, targets] of edges) {
    const source = read(file);
    if (source !== undefined && startsContainerWithoutDatabase(source)) reaching.add(file);
    for (const target of targets) {
      if (!reverse.has(target)) reverse.set(target, []);
      reverse.get(target)!.push(file);
    }
  }
  const queue = [...reaching];
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const parent of reverse.get(file) ?? []) {
      if (reaching.has(parent)) continue;
      reaching.add(parent);
      queue.push(parent);
    }
  }
  return entries.filter(({ path, source }) => {
    if (source.includes("TEST_DATABASE_URL") || exemptions[path] || containerExemptions[path]
      || path.endsWith(".docker.postgres.test.ts")) return false;
    return reaching.has(resolve(root, path));
  }).map(({ path }) => path).sort();
}

describe("PostgreSQL test filename contract", () => {
  it.each(["page_postgres_harness.js", "test-database-lease.mjs"])(
    "detects an incorrectly named test importing %s", (harnessFile) => {
      expect(violations([{ path: "tests/missing.test.ts", source: `import { x } from "./${harnessFile}";` }])).toEqual(["tests/missing.test.ts"]);
    },
  );

  it("names direct harness users for the PostgreSQL test policy", () => {
    const entries = ["soul-server-ts/tests", "orch-server-ts/tests"].flatMap((dir) => files(resolve(root, dir)))
      .map((file) => ({ path: relative(root, file).replaceAll("\\", "/"), source: readFileSync(file, "utf8") }));
    expect(violations(entries)).toEqual([]);
  });

  it("has no test that starts a container without reading TEST_DATABASE_URL", () => {
    const synthetic = 'import { startPostgresTestContainer } from "../../packages/db-schema/scripts/postgres-test-container.mjs";';
    expect(containerWithoutExternalDatabase([{ path: "tests/a.postgres.test.ts", source: synthetic }])).toEqual(["tests/a.postgres.test.ts"]);
    expect(containerWithoutExternalDatabase([{ path: "tests/a.docker.postgres.test.ts", source: synthetic }])).toEqual([]);
    const entries = ["soul-server-ts/tests", "orch-server-ts/tests"].flatMap((dir) => files(resolve(root, dir)))
      .map((file) => ({ path: relative(root, file).replaceAll("\\", "/"), source: readFileSync(file, "utf8") }));
    expect(containerWithoutExternalDatabase(entries)).toEqual([]);
  });

  it("detects container use through a local relative helper", () => {
    const indirect = 'import { fixture } from "./p2_fixture.js";';
    expect(containerWithoutExternalDatabase([
      { path: "orch-server-ts/tests/probe.postgres.test.ts", source: indirect },
    ])).toEqual(["orch-server-ts/tests/probe.postgres.test.ts"]);
    expect(containerWithoutExternalDatabase([
      { path: "orch-server-ts/tests/probe.docker.postgres.test.ts", source: indirect },
    ])).toEqual([]);
  });
});
