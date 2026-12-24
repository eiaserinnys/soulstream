// Secrets, PostgreSQL roles and databases, and the schema, in the order of install.sh.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, log, readEnvValue, run } from './lib.mjs';
import { PASSWORD_RULE_MESSAGE, readAtomApiKey, validateAdminPassword } from './render_config.mjs';
import { readInstallChoices } from './install_state.mjs';

const hex = (bytes) => randomBytes(bytes).toString('hex');

function hasPendingAdminPassword(ctx) {
  const pending = readInstallChoices({ platform: ctx.platform, root: ctx.soulDir, installRoot: ctx.installRoot }).pendingOverwrites;
  return Array.isArray(pending) && pending.includes('adminPassword');
}

const CENTRAL_READ_FAILURE = 'Cannot read the runtime settings database. Make sure PostgreSQL is running, then rerun the installer.';

function readCentralAdminPassword(ctx) {
  if (!existsSync(join(ctx.soulDir, '.env.orch'))) return '';
  let exists, table, output;
  try {
    exists = psql(ctx, ['-c', "SELECT 1 FROM pg_database WHERE datname='soulstream'"]).trim();
    if (exists !== '1') return '';
    table = psql(ctx, ['-c', "SELECT to_regclass('public.system_settings') IS NOT NULL"], { db: 'soulstream' }).trim();
    if (table !== 't') return '';
    output = psql(ctx, ['-c', "SELECT value #>> '{authBoundary,dashboardAdminPassword}' FROM system_settings WHERE setting_key='central_runtime_config'"], { db: 'soulstream' });
  } catch (error) {
    throw fail(`${error.message}\n${CENTRAL_READ_FAILURE}`);
  }
  const value = output.replace(/\r?\n$/, '');
  if (value === '') return '';
  if (!validateAdminPassword(value)) {
    throw fail(`${PASSWORD_RULE_MESSAGE} The dashboard administrator password in runtime settings does not follow this rule. Change it in Settings > Runtime settings > Auth boundary, or rerun the installer with -AdminPasswordFile.`);
  }
  return value;
}

export function readExistingAdminPassword(ctx) {
  if (!hasPendingAdminPassword(ctx)) {
    const central = readCentralAdminPassword(ctx);
    if (central !== '') return central;
  }
  const saved = join(ctx.soulDir, '.admin-password');
  if (existsSync(saved)) {
    const value = readFileSync(saved, 'utf8').replace(/\r?\n$/, '');
    if (value !== '') return value;
  }
  return readEnvValue(join(ctx.soulDir, '.env.orch'), 'DASHBOARD_ADMIN_PASSWORD') || readEnvValue(join(ctx.atomDir, '.env'), 'DASHBOARD_ADMIN_PASSWORD');
}

// Keeps every secret an earlier run wrote and generates only what is missing; the administrator password
// is the one of --admin-password-file when given. Writes <soulstream>/.admin-password, the only copy besides the env files.
export function prepareSecrets(ctx, adminPasswordFile) {
  const orchEnv = join(ctx.soulDir, '.env.orch');
  const databaseUrl = readEnvValue(orchEnv, 'DATABASE_URL');
  const fromUrl = /^postgresql:\/\/soulstream:([^@]+)@/.exec(databaseUrl)?.[1] ?? '';
  const secrets = {
    bearer: readEnvValue(orchEnv, 'AUTH_BEARER_TOKEN') || hex(32),
    jwt: readEnvValue(orchEnv, 'JWT_SECRET') || hex(32),
    dbPassword: fromUrl || hex(32),
    atomJwt: readEnvValue(join(ctx.atomDir, '.env'), 'JWT_SECRET') || hex(32),
    adminPassword: '',
    adminPasswordIsNew: false,
  };
  if (adminPasswordFile) {
    secrets.adminPassword = readFileSync(adminPasswordFile, 'utf8').replace(/\r?\n$/, '');
    if (!validateAdminPassword(secrets.adminPassword)) throw fail(PASSWORD_RULE_MESSAGE);
  } else {
    secrets.adminPassword = readExistingAdminPassword(ctx);
    if (secrets.adminPassword === '') {
      secrets.adminPassword = hex(12);
      secrets.adminPasswordIsNew = true;
    }
  }
  mkdirSync(ctx.soulDir, { recursive: true });
  const temp = join(ctx.soulDir, `.admin-password.${process.pid}`);
  writeFileSync(temp, `${secrets.adminPassword}\n`, { mode: 0o600 });
  renameSync(temp, join(ctx.soulDir, '.admin-password'));
  return secrets;
}

const sqlLiteral = (value) => `'${value.replaceAll("'", "''")}'`;

export function psql(ctx, args, { input, db = 'postgres', vars = [] } = {}) {
  const command = ctx.pgBin ? join(ctx.pgBin, ctx.platform === 'win32' ? 'psql.exe' : 'psql') : 'psql';
  return run(command, [
    '-h', '127.0.0.1', '-p', String(ctx.ports.postgres), '-U', 'postgres', '-d', db, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1',
    ...vars.flatMap((v) => ['-v', v]), ...args,
  ], { input, capture: true, env: { PGPASSWORD: ctx.postgresPassword }, label: 'psql' });
}

export function setupDatabases(ctx, secrets) {
  const roleExists = psql(ctx, ['-c', "SELECT 1 FROM pg_roles WHERE rolname='soulstream'"]).trim() === '1';
  const verb = roleExists ? 'ALTER' : 'CREATE';
  psql(ctx, [], { input: `${verb} ROLE soulstream LOGIN PASSWORD ${sqlLiteral(secrets.dbPassword)};\n` });
  for (const name of ['soulstream', 'atom']) {
    const exists = psql(ctx, ['-c', `SELECT 1 FROM pg_database WHERE datname='${name}'`]).trim() === '1';
    if (!exists) psql(ctx, ['-c', `CREATE DATABASE ${name} OWNER soulstream`]);
  }
}

export function atomSchemaReady(ctx) {
  const answer = psql(ctx, ['-c', "SELECT current_database() = 'atom' AND to_regclass('public.cards') IS NOT NULL AND to_regclass('public.agents') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agents' AND column_name = 'scope')"], { db: 'atom' });
  return answer.trim() === 't';
}

const BACKUP_KEEP = 3;
const BACKUP_RESUMABLE_STATUSES = ['preflight_complete', 'apply_started', 'apply_failed'];
const pgTool = (ctx, name) => (ctx.pgBin ? join(ctx.pgBin, `${name}.exe`) : name);

// The environment install.sh release_phase gives the executor. The installer authority refuses Haniel evidence, so those
// variables are blanked here even if the caller has them.
function releaseEnvironment(ctx, head) {
  const release = `clean-${head.slice(0, 12)}`;
  return {
    HANIEL_SERVICE_ENV_FILE: join(ctx.soulDir, '.env.orch'),
    HANIEL_TARGET_HEAD: head,
    HANIEL_PREVIOUS_HEAD: head,
    HANIEL_RELEASE_ID: release,
    SOULSTREAM_RELEASE_ID: release,
    HANIEL_REQUEST_ID: `installer-${head}`,
    HANIEL_DEPLOY_REPO: 'soulstream',
    HANIEL_BACKUP_DIR: join(ctx.soulDir, '.local', 'database-release', release),
    HANIEL_DEPLOYMENT_JOURNAL: '',
    HANIEL_QUIESCENCE_RECEIPT: '',
    HANIEL_NODE_ID: '',
    SOULSTREAM_INSTALLER_SERVICE_PORTS: [ctx.ports.orch, ctx.ports.atom, ctx.ports.worker, ctx.ports.mcp].join(','),
  };
}

// Dumps the soulstream database to <soulstream>/.local/backups before a destructive upgrade, as install.sh backup_database does:
// the dump counts only after pg_restore reads it back, and the oldest beyond BACKUP_KEEP are removed.
function backupDatabase(ctx, head) {
  const dir = join(ctx.soulDir, '.local', 'backups');
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.soulstream.${process.pid}`);
  const env = { PGPASSWORD: ctx.postgresPassword };
  try {
    run(pgTool(ctx, 'pg_dump'), ['-h', '127.0.0.1', '-p', String(ctx.ports.postgres), '-U', 'postgres', '--format=custom', '--no-password', '-d', 'soulstream', '-f', temp], { env, capture: true, label: 'pg_dump' });
    run(pgTool(ctx, 'pg_restore'), ['--list', temp], { capture: true, label: 'pg_restore --list' });
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
  const final = join(dir, `soulstream-${stamp}-to-${head.slice(0, 12)}.pgdump`);
  renameSync(temp, final);
  log(`Database backup: ${final}`);
  const dumps = readdirSync(dir).filter((name) => /^soulstream-\d{8}T\d{6}Z-.*\.pgdump$/.test(name)).sort();
  for (const name of dumps.slice(0, Math.max(0, dumps.length - BACKUP_KEEP))) rmSync(join(dir, name), { force: true });
}

// A database that already holds Soulstream goes through the release executor under the installer authority, in the order of
// install.sh setup_schema: preflight, a backup when the upgrade is destructive, apply, verify. An empty database is initialized directly.
export function setupSchema(ctx, secrets) {
  const head = run('git', ['-C', ctx.soulDir, 'rev-parse', 'HEAD'], { capture: true }).trim();
  const populated = psql(ctx, ['-c', "SELECT to_regclass('public.users') IS NOT NULL"], { db: 'soulstream' }).trim() === 't';
  const migrate = join('packages', 'db-schema', 'scripts', 'migrate.mjs');
  if (populated) {
    const executor = join('packages', 'db-schema', 'scripts', 'release-executor.mjs');
    const env = releaseEnvironment(ctx, head);
    const phase = (name) => {
      const output = run(process.execPath, [executor, name, '--manifest', join('install', 'release-manifest-installer.json'), '--database-contract', join('install', 'database-release-installer.json')], { cwd: ctx.soulDir, env, capture: true, label: `database release ${name}` });
      return JSON.parse(output.trim().split('\n').at(-1));
    };
    log('Database schema: preflight');
    const plan = phase('preflight');
    if (plan.ok !== true || typeof plan.operation !== 'string' || typeof plan.status !== 'string' || typeof plan.pending_count !== 'number' || typeof plan.pending_additive_only !== 'boolean') {
      throw fail('Database release preflight returned an unexpected result.');
    }
    if (plan.operation === 'upgrade' && plan.pending_additive_only === false && BACKUP_RESUMABLE_STATUSES.includes(plan.status) && plan.pending_count > 0) backupDatabase(ctx, head);
    log('Database schema: apply');
    phase('apply');
    log('Database schema: verify');
    phase('verify');
    run(process.execPath, [migrate, 'verify'], { cwd: ctx.soulDir, env: { HANIEL_SERVICE_ENV_FILE: env.HANIEL_SERVICE_ENV_FILE, SOULSTREAM_RELEASE_ID: env.SOULSTREAM_RELEASE_ID }, capture: true, label: 'migrate verify' });
  } else {
    const release = `clean-${head.slice(0, 12)}`;
    const env = {
      DATABASE_URL: `postgresql://soulstream:${secrets.dbPassword}@127.0.0.1:${ctx.ports.postgres}/soulstream`,
      SOULSTREAM_RELEASE_ID: release,
      HANIEL_BACKUP_DIR: join(ctx.soulDir, '.local', 'database-release', release),
    };
    log('Database schema: fresh-install');
    run(process.execPath, [migrate, 'fresh-install'], { cwd: ctx.soulDir, env, capture: true, label: 'migrate fresh-install' });
    run(process.execPath, [migrate, 'verify'], { cwd: ctx.soulDir, env, capture: true, label: 'migrate verify' });
  }
  psql(ctx, [], {
    db: 'soulstream',
    vars: ['owner=owner@local', 'display_name=Owner'],
    input: "INSERT INTO users (email, display_name, is_admin) SELECT :'owner', :'display_name', TRUE WHERE NOT EXISTS (SELECT 1 FROM user_email_aliases WHERE email = :'owner') AND (:'owner' <> 'owner@local' OR NOT EXISTS (SELECT 1 FROM user_identities WHERE provider = 'password' AND issuer = 'local' AND subject = 'installation-owner')) ON CONFLICT (email) DO NOTHING;\n",
  });
  const atomKeyPath = join(ctx.soulDir, '.atom-api-key');
  if (existsSync(atomKeyPath)) {
    const atomApiKey = readAtomApiKey(atomKeyPath);
    const serverConfig = `{"url":"http://127.0.0.1:${ctx.ports.atom}/mcp","headers":{"x-api-key":"{{secret:srv-atom-hdr-x-api-key}}"}}`;
    psql(ctx, [], {
      db: 'soulstream',
      input: `INSERT INTO mcp_secrets (name, value) VALUES ('srv-atom-hdr-x-api-key', ${sqlLiteral(atomApiKey)}) ON CONFLICT (name) DO NOTHING;\n`
        + `INSERT INTO mcp_servers (id, name, type, config, node_scope) VALUES ('atom', 'atom', 'streamable_http', ${sqlLiteral(serverConfig)}::jsonb, '["local"]'::jsonb) ON CONFLICT (id) DO NOTHING;\n`,
    });
  }
}
