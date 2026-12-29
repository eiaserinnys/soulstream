import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATION_LOCK_NAMESPACE = 260719;
export const MIGRATION_LOCK_ID = 1;
export const LEGACY_BETA_V1_REFERENCE_SHA = "d7f7868ef9c31533e6a66c6b410c6fa51785df34";
export const LEGACY_BETA_V1_LEDGER_COUNT = 183;
export const LEGACY_BETA_V1_LEDGER_DIGEST = "8fc08a07f1eb85ef9d96f6bd27cf11cbef79793110d5574d2dee3398c771013a";
export const LEGACY_V1_REFERENCE_SHA = "93cf815748fdf6a62fec06a2b45430c354456dbe";
export const LEGACY_V1_LEDGER_COUNT = 185;
export const LEGACY_V1_LEDGER_DIGEST = "85774f274e52b8b7d54153397fad5020630184a5b3c8e59b06ebb38c2dfada71";
const APPLY_PINNED_V1_FIRST = `apply the pinned v1 release ${LEGACY_V1_REFERENCE_SHA} first`;

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const migrationDirectory = resolve(packageRoot, "sql/migrations");
export const migrationManifestPath = resolve(packageRoot, "migration-manifest.json");
export const canonicalSchemaPath = resolve(packageRoot, "sql/schema.sql");
/**
 * **워커의** 배포 설정 파일 경로 — `.env.soul-server-ts`.
 *
 * 여기서 `HANIEL_SERVICE_ENV_FILE` 을 보면 안 된다. 그 변수는 "지금 릴리스 중인
 * 서비스"를 가리키는데, 워커 설정을 원하는 호출자에게 그것을 주면 orch 를
 * 배포하는 동안 orch 의 env 를 워커 것인 양 건네게 된다. 실제로 그렇게 해서
 * release health 가 MCP_ENABLED 를 잃고 HOST/PORT/AUTH_BEARER_TOKEN 까지
 * orch 값으로 덮인 적이 있다. 배포 중인 서비스의 설정이 필요하면
 * `releaseServiceEnvironmentPath` 를 쓴다.
 */
export function deploymentEnvironmentPath(env = process.env, cwd = process.cwd()) {
  const serviceCwd = env.HANIEL_SERVICE_CWD?.trim();
  return resolve(serviceCwd || cwd, ".env.soul-server-ts");
}

/**
 * **지금 릴리스 중인 서비스의** 설정 파일 경로.
 *
 * Haniel 은 그 서비스의 `release_env_file` 을 0600 임시 스냅샷으로 복사한 뒤
 * `HANIEL_SERVICE_ENV_FILE` 에 **경로만** 넘긴다. 값은 자식 env 에 합쳐지지 않고
 * `DATABASE_URL`·`PG*` 는 오히려 제거되므로, 이 파일을 읽지 않으면 배포 대상
 * 서비스의 설정에 닿을 방법이 없다.
 *
 * 마이그레이션·릴리스 도구 전용이다. 넘어오지 않으면 워커 경로로 돌아간다.
 */
export function releaseServiceEnvironmentPath(env = process.env, cwd = process.cwd()) {
  const serviceEnvFile = env.HANIEL_SERVICE_ENV_FILE?.trim();
  if (serviceEnvFile) {
    const serviceCwd = env.HANIEL_SERVICE_CWD?.trim();
    return resolve(serviceCwd || cwd, serviceEnvFile);
  }
  return deploymentEnvironmentPath(env, cwd);
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function migrationSha256(sql) {
  return sha256(sql.replace(/\r\n?/g, "\n"));
}

/**
 * 마이그레이션·릴리스 도구가 쓸 데이터베이스 접속 문자열.
 *
 * `MIGRATION_DATABASE_URL`이 있으면 그것을 먼저 쓴다. 런타임 역할과 DDL 역할을
 * 분리한 배포에서 쓰라고 있는 자리다 — 런타임 역할에 CREATE 권한을 주지 않고도
 * 마이그레이션만 별도 자격증명으로 돌릴 수 있다. 없으면 기존대로 `DATABASE_URL`.
 *
 * 비어 있거나 공백뿐이면 "주지 않은 것"으로 본다. 아래 검증이 이미 그 규칙이라
 * 두 변수에 같은 규칙을 적용한다.
 */
export function readDatabaseUrl(env = process.env) {
  const value = env.MIGRATION_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (!value) throw new Error("DATABASE_URL is required");
  if (!value.startsWith("postgres://") && !value.startsWith("postgresql://")) {
    throw new Error("DATABASE_URL must be postgres:// or postgresql://");
  }
  return value;
}

export function readReleaseId(env = process.env, { required = true } = {}) {
  const value = (env.HANIEL_RELEASE_ID ?? env.SOULSTREAM_RELEASE_ID)?.trim();
  if (!value && required) {
    throw new Error("HANIEL_RELEASE_ID or SOULSTREAM_RELEASE_ID is required");
  }
  return value ?? null;
}

export async function loadMigrationManifest() {
  const parsed = JSON.parse(await readFile(migrationManifestPath, "utf8"));
  if (parsed?.schema_version !== "soulstream.migrations.v1") {
    throw new Error("migration manifest schema must be soulstream.migrations.v1");
  }
  if (!Array.isArray(parsed.migrations) || parsed.migrations.length === 0) {
    throw new Error("migration manifest must contain migrations");
  }

  const files = (await readdir(migrationDirectory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const ids = parsed.migrations.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) throw new Error("duplicate migration ID");
  if (JSON.stringify(ids) !== JSON.stringify([...ids].sort())) {
    throw new Error("migration manifest order must be lexical by full filename");
  }
  if (JSON.stringify(ids) !== JSON.stringify(files)) {
    throw new Error("migration manifest must list every SQL file exactly once");
  }

  const migrations = [];
  for (const [ordinal, entry] of parsed.migrations.entries()) {
    if (!/^\d{3}[a-z]?_[a-z0-9_]+\.sql$/.test(entry.id)) {
      throw new Error(`invalid full-filename migration ID: ${entry.id}`);
    }
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`invalid migration checksum: ${entry.id}`);
    }
    const path = resolve(migrationDirectory, entry.id);
    const sql = await readFile(path, "utf8");
    const actual = migrationSha256(sql);
    if (actual !== entry.sha256) {
      throw new Error(
        `migration checksum differs for ${entry.id}: expected ${entry.sha256}, got ${actual}`,
      );
    }
    migrations.push({ ...entry, ordinal: ordinal + 1, path, sql });
  }
  return migrations;
}

export function validateLedger(migrations, rows) {
  if (!Array.isArray(rows)) throw new Error("migration ledger must be an array");
  if (rows.length > migrations.length) throw new Error("migration ledger is longer than manifest");

  for (const [index, row] of rows.entries()) {
    const expected = migrations[index];
    const ordinal = Number(row.ordinal);
    if (row.migration_id !== expected.id || ordinal !== expected.ordinal) {
      throw new Error(
        `migration ledger order differs at ordinal ${index + 1}: ${row.migration_id}`,
      );
    }
    if (row.checksum !== expected.sha256) {
      throw new Error(`applied migration checksum differs: ${row.migration_id}`);
    }
  }
  return migrations.slice(rows.length);
}

export function computeLedgerDigest(rows) {
  return sha256([...rows]
    .sort((left, right) => Number(left.ordinal) - Number(right.ordinal))
    .map((row) => `${row.ordinal}\t${row.migration_id}\t${row.checksum}\n`)
    .join(""));
}

export function classifySchemaState(shape) {
  const table = (kind) => kind === "r" || kind === "p";
  if (!shape.sessions && !shape.folders && !shape.cards) return "empty";
  if (table(shape.folders) && table(shape.cards) && table(shape.cardReports) && table(shape.cardQuestions)
    && shape.cardsHaveFolderRequest && shape.sessionsHaveCard && table(shape.folderOperations)) return "current";
  throw new Error(`ambiguous database schema state: ${JSON.stringify(shape)}; ${APPLY_PINNED_V1_FIRST}`);
}

export function buildMigrationPlan(migrations, ledger, shape) {
  const state = classifySchemaState(shape);
  if (state === "current" && (
    (ledger.length === LEGACY_V1_LEDGER_COUNT && computeLedgerDigest(ledger) === LEGACY_V1_LEDGER_DIGEST)
    || (ledger.length === LEGACY_BETA_V1_LEDGER_COUNT && computeLedgerDigest(ledger) === LEGACY_BETA_V1_LEDGER_DIGEST)
  )) {
    return { state, bootstrap: [], pending: [...migrations], rebase: true };
  }
  const startsAtBaseline = ledger.length > 0
    ? ledger[0].migration_id === migrations[0].id
    : state === "empty";
  if (!startsAtBaseline) {
    throw new Error(
      `unsupported migration ledger (${ledger.length} rows, ${state} schema): ${APPLY_PINNED_V1_FIRST}`,
    );
  }
  const pending = validateLedger(migrations, ledger);
  if (ledger.length > 0 && pending.length === 0 && state !== "current") {
    throw new Error(`complete migration ledger conflicts with ${state} schema`);
  }
  return { state, bootstrap: [], pending };
}
