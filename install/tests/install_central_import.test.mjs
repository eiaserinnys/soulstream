import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFakeCommands } from './support/fake_commands.mjs';
import { copyCommonFiles } from './support/common_files.mjs';
import { writeCommands } from './support/fixtures.mjs';

const script = resolve('install/install.sh');
const UUID = '11111111-2222-4333-8444-555555555555';

const ORCH_FULL = [
  'ENVIRONMENT=production', 'HOST=127.0.0.1', 'PORT=5200', 'DATABASE_URL=postgresql://u:p@127.0.0.1:5432/soulstream',
  'MIGRATION_DATABASE_URL=postgresql://u:p@127.0.0.1:5432/soulstream', 'AUTH_BEARER_TOKEN=bearer', 'JWT_SECRET=jwt',
  'SYSTEM_BEARER_TOKEN=sys', 'DASHBOARD_ADMIN_PASSWORD=pass', 'SOULSTREAM_PUBLIC_URL=http://127.0.0.1:5200',
  'CORS_ALLOWED_ORIGINS=http://127.0.0.1:5200', 'LEGACY_SERVICE_ACCESS=off', 'DEFAULT_PAS_AGENT_ID=pas',
  'SKILL_CATALOG_NODE_ID=' + UUID, 'DOMAIN_CATALOG_NODE_ID=', 'ATOM_ENABLED=true', 'SYSTEM_TIMEZONE=Asia/Seoul',
  'CUSTOM_SETTING=keep=me', '# user note',
].join('\n') + '\n';
const WORKER_FULL = [
  'ENVIRONMENT=production', 'DATABASE_URL=postgresql://u:p@127.0.0.1:5432/soulstream', 'HOST=127.0.0.1', 'PORT=4205',
  'SOULSTREAM_NODE_ID=local', 'SOULSTREAM_UPSTREAM_URL=ws://127.0.0.1:5200/ws/node', 'SOULSTREAM_BACKENDS=claude,codex',
  'AUTH_BEARER_TOKEN=bearer', 'JWT_SECRET=jwt', 'EVENT_OUTBOX_DIR=/r/.local/event-outbox',
  'AGENT_PROFILE_CACHE_PATH=/r/.local/cache/agent-profiles.json', 'MCP_INTERNAL_PORT=4206',
  'PORTABLE_LOCAL_MCP_AUTHORIZATION="Bearer bearer"', 'AGENT_COMMON_FILES_DIR=/r/.local/agent-common',
  'WORKTREE_MCP_ENABLED=true', 'WORKTREE_PROJECTS_ROOT=/home/soulstream/workspace/.projects',
  'CLAUDE_AUTH_TOKEN_PATH=/home/soulstream/.claude/.credentials.json', 'CODEX_ADAPTER_MODE=app-server',
  'CLAUDE_CODE_EXECPATH=/x', 'DISABLE_AUTOUPDATER=1', 'CODEX_HOME=/w/.codex', 'CLAUDE_CONFIG_DIR=/w/.claude',
  'HANIEL_ORCH_VAULT_ENV_FILE=/v/env', 'HANIEL_ORCH_VAULT_SECRET_PATH=/v/path', 'HANIEL_ORCH_VAULT_SECRET_KEY=vault-key',
  'CUSTOM_WORKER=stay', '# worker note',
].join('\n') + '\n';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'install-central-import-'));
  const home = join(dir, 'home'), root = join(home, 'soulstream'), atomRoot = join(home, 'atom');
  copyCommonFiles(root);
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(atomRoot, { recursive: true });
  writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify({ skill_catalog: UUID, domain_catalog: null }));
  writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
  writeFileSync(join(root, '.env.orch'), ORCH_FULL);
  writeFileSync(join(root, '.env.soul-server-ts'), WORKER_FULL);
  writeFileSync(join(atomRoot, '.env'), 'DASHBOARD_ADMIN_PASSWORD=pass\n');
  const fake = createFakeCommands(dir);
  return { dir, home, root, atomRoot, fake, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const keys = (text) => text.split('\n').filter(Boolean).map((line) => line.replace(/=.*/, ''));
const valueOf = (text, key) => text.split('\n').find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);

function render(t, { args = [], tail = ':' } = {}) {
  return spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; home=$2; root=$3; atom=$4; shift 4
as_soul() { if [[ "$1" == git ]]; then printf abc; else "$@"; fi; }
parse_args "$@"
TAILSCALE_DNS=node.tailnet.ts.net; TAILSCALE_USER=owner@example.com
INSTALL_ROOT=$root
resolve_backends "$root"
setup_secrets "$root" "$atom"
init_atom "$atom" > /dev/null
render_config "$home" "$root"
${tail}`, 'bash', script, t.home, t.root, t.atomRoot, ...args], { encoding: 'utf8', env: t.fake.env() });
}

test('trim_env_files keeps bootstrap keys and unknown user keys and removes known keys', () => {
  const t = fixture();
  try {
    const result = spawnSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; shift; trim_env_files "$1"', 'bash', script, t.root], { encoding: 'utf8', env: t.fake.env() });
    assert.equal(result.status, 0, result.stderr);
    const orch = readFileSync(join(t.root, '.env.orch'), 'utf8');
    const worker = readFileSync(join(t.root, '.env.soul-server-ts'), 'utf8');
    for (const key of ['ENVIRONMENT', 'HOST', 'PORT', 'DATABASE_URL', 'MIGRATION_DATABASE_URL', 'AUTH_BEARER_TOKEN']) assert.ok(keys(orch).includes(key), `orch keeps ${key}`);
    for (const key of ['JWT_SECRET', 'SYSTEM_BEARER_TOKEN', 'DASHBOARD_ADMIN_PASSWORD', 'SOULSTREAM_PUBLIC_URL', 'CORS_ALLOWED_ORIGINS', 'LEGACY_SERVICE_ACCESS', 'DEFAULT_PAS_AGENT_ID', 'SKILL_CATALOG_NODE_ID', 'ATOM_ENABLED', 'SYSTEM_TIMEZONE']) assert.ok(!keys(orch).includes(key), `orch drops ${key}`);
    assert.equal(valueOf(orch, 'CUSTOM_SETTING'), 'keep=me');
    assert.ok(orch.includes('# user note'));
    for (const key of ['ENVIRONMENT', 'DATABASE_URL', 'HOST', 'PORT', 'SOULSTREAM_NODE_ID', 'SOULSTREAM_UPSTREAM_URL', 'AUTH_BEARER_TOKEN', 'EVENT_OUTBOX_DIR', 'AGENT_PROFILE_CACHE_PATH', 'MCP_INTERNAL_PORT', 'PORTABLE_LOCAL_MCP_AUTHORIZATION', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'HANIEL_ORCH_VAULT_ENV_FILE', 'HANIEL_ORCH_VAULT_SECRET_PATH', 'HANIEL_ORCH_VAULT_SECRET_KEY']) assert.ok(keys(worker).includes(key), `worker keeps ${key}`);
    for (const key of ['SOULSTREAM_BACKENDS', 'JWT_SECRET', 'AGENT_COMMON_FILES_DIR', 'WORKTREE_MCP_ENABLED', 'WORKTREE_PROJECTS_ROOT', 'CLAUDE_AUTH_TOKEN_PATH', 'CODEX_ADAPTER_MODE', 'CLAUDE_CODE_EXECPATH', 'DISABLE_AUTOUPDATER']) assert.ok(!keys(worker).includes(key), `worker drops ${key}`);
    assert.equal(valueOf(worker, 'CUSTOM_WORKER'), 'stay');
    assert.ok(worker.includes('# worker note'));
    assert.equal(statSync(join(t.root, '.env.orch')).mode & 0o777, 0o600);
    assert.equal(statSync(join(t.root, '.env.soul-server-ts')).mode & 0o777, 0o600);
    const again = spawnSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; shift; trim_env_files "$1"', 'bash', script, t.root], { encoding: 'utf8', env: t.fake.env() });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(join(t.root, '.env.orch'), 'utf8'), orch);
    assert.equal(readFileSync(join(t.root, '.env.soul-server-ts'), 'utf8'), worker);
  } finally { t.cleanup(); }
});

test('import_config pipes the worker seed and passes overwrite flags, and failure leaves env files untouched', () => {
  const t = fixture();
  try {
    const pwFile = join(t.dir, 'pw');
    writeFileSync(pwFile, 'adminpass1\n');
    const log = join(t.dir, 'as-soul.log');
    const run = (failStep = '') => spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; root=$2; atom=$3; log=$4; pw=$5; shift 5
as_soul() { printf '%s\\n' "$*" >> "$log"; return \${FAIL_STEP:-0}; }
parse_args --public-url https://soul.example.com --atom-public-url https://atom.example.com --backends codex --admin-password-file "$pw"
record_pending_overwrites "$root"
import_config "$root"`, 'bash', script, t.root, t.atomRoot, log, pwFile], { encoding: 'utf8', env: t.fake.env(failStep ? { FAIL_STEP: failStep } : {}) });
    const failed = run('3');
    assert.notEqual(failed.status, 0);
    assert.equal(readFileSync(join(t.root, '.env.orch'), 'utf8'), ORCH_FULL);
    assert.equal(readFileSync(join(t.root, '.env.soul-server-ts'), 'utf8'), WORKER_FULL);
    const logged = readFileSync(log, 'utf8');
    for (const flag of ['--import-env', '--worker-seed-stdin', '--overwrite-public-url', '--overwrite-atom-public-url', '--overwrite-backends', '--overwrite-admin-password']) assert.ok(logged.includes(flag), `${flag} missing in ${logged}`);
    assert.ok(!logged.includes('--admin-password-env-file'));
    assert.ok(!logged.includes('adminpass1'));
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    const orch = readFileSync(join(t.root, '.env.orch'), 'utf8');
    assert.ok(!keys(orch).includes('JWT_SECRET'));
    assert.ok(keys(orch).includes('AUTH_BEARER_TOKEN'));
    assert.ok(!keys(readFileSync(join(t.root, '.env.soul-server-ts'), 'utf8')).includes('SOULSTREAM_BACKENDS'));
  } finally { t.cleanup(); }
});

test('render_config records choices in the state file, preserves them after env shrink, and treats a state-less keyless env as an old install', () => {
  const t = fixture();
  try {
    const first = render(t, { args: ['--public-url', 'https://soul.example.com', '--atom-public-url', 'https://atom.example.com', '--backends', 'claude,codex'] });
    assert.equal(first.status, 0, first.stderr);
    const stateFile = join(t.root, '.soulstream-install-state.json');
    assert.ok(existsSync(stateFile));
    const choices = JSON.parse(readFileSync(stateFile, 'utf8')).choices;
    assert.deepEqual(choices, {
      backends: 'claude,codex', publicUrl: 'https://soul.example.com',
      corsAllowedOrigins: 'https://soul.example.com,http://127.0.0.1:5200,http://localhost:5200',
      atomPublicUrl: 'https://atom.example.com', legacyServiceAccess: 'off',
      tailscaleAuthEnabled: false, worktreeProjectsRoot: join(t.home, 'workspace', '.projects'),
    });
    const shrink = (file, drop) => {
      const kept = readFileSync(file, 'utf8').split('\n').filter((line) => !drop.some((key) => line.startsWith(`${key}=`))).join('\n');
      writeFileSync(file, kept);
    };
    shrink(join(t.root, '.env.orch'), ['SOULSTREAM_PUBLIC_URL', 'CORS_ALLOWED_ORIGINS', 'ATOM_PUBLIC_URL', 'LEGACY_SERVICE_ACCESS']);
    shrink(join(t.root, '.env.soul-server-ts'), ['SOULSTREAM_BACKENDS', 'WORKTREE_PROJECTS_ROOT']);
    const rerun = render(t, { tail: 'trim_env_files "$root"; finish_message "$root"' });
    assert.equal(rerun.status, 0, rerun.stderr);
    const orch = readFileSync(join(t.root, '.env.orch'), 'utf8');
    assert.ok(!orch.includes('SOULSTREAM_PUBLIC_URL='));
    assert.equal(JSON.parse(readFileSync(join(t.root, '.soulstream-install-state.json'), 'utf8')).choices.publicUrl, 'https://soul.example.com');
    assert.match(rerun.stdout, /Soulstream: https:\/\/soul\.example\.com/);
    assert.match(rerun.stdout, /Atom: https:\/\/atom\.example\.com/);
    mkdirSync(join(t.root, '.local'), { recursive: true });
    const statePath = join(t.root, '.local', 'install-state.json');
    writeFileSync(statePath, JSON.stringify({ status: 'updating', step: 'Writing configuration', repositories: { soulstream: { path: 'x' } } }));
    const merged = render(t, { args: ['--backends', 'codex'] });
    assert.equal(merged.status, 0, merged.stderr);
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(state.status, 'updating');
    assert.equal(state.repositories.soulstream.path, 'x');
    assert.equal(state.choices.backends, 'codex');
    shrink(join(t.root, '.env.soul-server-ts'), ['SOULSTREAM_BACKENDS']);
    rmSync(stateFile, { force: true });
    const fromEnvless = render(t);
    assert.equal(fromEnvless.status, 0, fromEnvless.stderr);
    assert.equal(valueOf(readFileSync(join(t.root, '.env.soul-server-ts'), 'utf8'), 'SOULSTREAM_BACKENDS'), 'codex');
    rmSync(statePath, { force: true });
    const old = readFileSync(join(t.root, '.env.orch'), 'utf8').split('\n').filter((line) => !line.startsWith('LEGACY_SERVICE_ACCESS=')).join('\n');
    writeFileSync(join(t.root, '.env.orch'), old);
    const upgrade = render(t);
    assert.equal(upgrade.status, 0, upgrade.stderr);
    assert.equal(valueOf(readFileSync(join(t.root, '.env.orch'), 'utf8'), 'LEGACY_SERVICE_ACCESS'), 'on');
  } finally { t.cleanup(); }
});

test('run_install places the import step between the schema and starting services', () => {
  const text = readFileSync(script, 'utf8');
  const fn = text.slice(text.indexOf('\nrun_install() {'), text.indexOf('\n}\n', text.indexOf('\nrun_install() {')));
  const at = (label) => fn.indexOf(`run_step '${label}'`);
  assert.ok(at('Initializing schema') < at('Importing configuration'));
  assert.ok(at('Importing configuration') < at('Starting services'));
  assert.match(fn, /run_step 'Importing configuration' import_config "\$root"/);
  const record = fn.indexOf('record_pending_overwrites "$root"');
  assert.ok(record >= 0);
  assert.ok(record < at('Preparing secrets'));
});

test('--tailscale --set-admin-password rotates the atom password without overwriting the central admin password', () => {
  const t = fixture();
  try {
    const init = spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; home=$2; root=$3; atom=$4; shift 4
as_soul() { if [[ "$1" == git ]]; then printf abc; else "$@"; fi; }
parse_args --backends codex
TAILSCALE=true; TAILSCALE_DNS=node.tailnet.ts.net; TAILSCALE_USER=owner@example.com
INSTALL_ROOT=$root
resolve_backends "$root"
record_pending_overwrites "$root"
setup_secrets "$root" "$atom"
render_config "$home" "$root"
clear_pending_overwrites "$root"`, 'bash', script, t.home, t.root, t.atomRoot], { encoding: 'utf8', env: t.fake.env() });
    assert.equal(init.status, 0, init.stderr);
    const log = join(t.dir, 'as-soul.log');
    const rotate = spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; home=$2; root=$3; atom=$4; log=$5; shift 5
as_soul() { printf '%s\\n' "$*" >> "$log"; if [[ "$1" == git ]]; then printf abc; fi; }
parse_args --tailscale --set-admin-password
TAILSCALE_DNS=node.tailnet.ts.net; TAILSCALE_USER=owner@example.com
PASSWORD_SOURCE=file; CHOSEN_ADMIN_PASSWORD=NewAtomPass9
INSTALL_ROOT=$root
resolve_backends "$root"
record_pending_overwrites "$root"
setup_secrets "$root" "$atom"
render_config "$home" "$root"
import_config "$root"`, 'bash', script, t.home, t.root, t.atomRoot, log], { encoding: 'utf8', env: t.fake.env() });
    assert.equal(rotate.status, 0, rotate.stderr);
    const logged = readFileSync(log, 'utf8');
    for (const flag of ['--import-env', '--worker-seed-stdin', '--overwrite-tailscale']) assert.ok(logged.includes(flag), `${flag} missing in ${logged}`);
    for (const flag of ['--overwrite-admin-password', '--admin-password-env-file']) assert.ok(!logged.includes(flag), `${flag} unexpectedly passed in ${logged}`);
    assert.equal(readFileSync(join(t.root, '.admin-password'), 'utf8').trim(), 'NewAtomPass9');
    const stateFile = join(t.root, '.soulstream-install-state.json');
    const stateText = readFileSync(stateFile, 'utf8');
    const state = JSON.parse(stateText);
    assert.equal(state.choices.tailscaleAuthEnabled, true);
    assert.equal(state.choices.pendingOverwrites, undefined);
    assert.ok(!stateText.includes('NewAtomPass9'));
    assert.ok(!stateText.includes('adminpass'));
  } finally { t.cleanup(); }
});

test('a failed explicit install keeps pending overwrites for the optionless rerun and clears them after success', () => {
  const t = fixture();
  try {
    const pwFile = join(t.dir, 'pw');
    writeFileSync(pwFile, 'RotatedPass9\n');
    const log = join(t.dir, 'as-soul.log');
    const run = (body, extra = {}) => spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; home=$2; root=$3; atom=$4; pw=$5; log=$6; shift 6
as_soul() { printf '%s\\n' "$*" >> "$log"; if [[ "\${FAIL_IMPORT:-0}" == 1 && "$1" == bash ]]; then return 7; fi; if [[ "$1" == git ]]; then printf abc; fi; }
INSTALL_ROOT=$root
${body}`, 'bash', script, t.home, t.root, t.atomRoot, pwFile, log], { encoding: 'utf8', env: t.fake.env(extra) });
    const first = run(`
parse_args --public-url https://soul.example.com --atom-public-url https://atom.example.com --backends codex --admin-password-file "$pw"
resolve_backends "$root"
record_pending_overwrites "$root"
setup_secrets "$root" "$atom"
render_config "$home" "$root"
import_config "$root"`, { FAIL_IMPORT: '1' });
    assert.notEqual(first.status, 0);
    const stateFile = join(t.root, '.soulstream-install-state.json');
    const firstState = JSON.parse(readFileSync(stateFile, 'utf8')).choices;
    assert.deepEqual([...firstState.pendingOverwrites].sort(), ['adminPassword', 'atomPublicUrl', 'backends', 'publicUrl']);
    assert.ok(!readFileSync(stateFile, 'utf8').includes('RotatedPass9'));
    assert.ok(readFileSync(join(t.root, '.env.orch'), 'utf8').includes('JWT_SECRET='));

    const second = run(`
parse_args
record_pending_overwrites "$root"
setup_secrets "$root" "$atom"
render_config "$home" "$root"
import_config "$root"`);
    assert.equal(second.status, 0, second.stderr);
    const logged = readFileSync(log, 'utf8');
    for (const flag of ['--overwrite-public-url', '--overwrite-atom-public-url', '--overwrite-backends', '--overwrite-admin-password']) assert.ok(logged.includes(flag), `${flag} missing in ${logged}`);
    assert.ok(!logged.includes('--admin-password-env-file'));
    const after = JSON.parse(readFileSync(stateFile, 'utf8')).choices;
    assert.equal(after.pendingOverwrites, undefined);
    assert.equal(after.publicUrl, 'https://soul.example.com');
    assert.equal(after.legacyServiceAccess, 'off');
    assert.ok(!readFileSync(join(t.root, '.env.orch'), 'utf8').includes('JWT_SECRET='));
    assert.ok(!readFileSync(stateFile, 'utf8').includes('RotatedPass9'));

    writeFileSync(log, '');
    const third = run(`
parse_args
record_pending_overwrites "$root"
setup_secrets "$root" "$atom"
render_config "$home" "$root"
printf 'LEGACY=%s\\n' "$(read_env_value "$root/.env.orch" LEGACY_SERVICE_ACCESS)"
import_config "$root"`);
    assert.equal(third.status, 0, third.stderr);
    assert.match(third.stdout, /LEGACY=off/);
    const thirdLog = readFileSync(log, 'utf8');
    for (const flag of ['--overwrite-public-url', '--overwrite-atom-public-url', '--overwrite-backends', '--overwrite-admin-password', '--overwrite-tailscale']) assert.ok(!thirdLog.includes(flag), `${flag} unexpectedly passed in ${thirdLog}`);
  } finally { t.cleanup(); }
});


const CENTRAL_PSQL = ({ log = '' } = {}) => `q=""
while (($#)); do
  if [[ "$1" == -c ]]; then q=$2; shift 2; else shift; fi
done
${log ? `printf '%s\\n' "$q" >> "${log}"\n` : ''}case "$q" in
  *pg_database*) printf '1\\n' ;;
  *"to_regclass('public.system_settings')"*) printf 't\\n' ;;
  *central_runtime_config*) printf '%s\\n' "$CENTRAL_ADMIN_PASSWORD" ;;
esac`;

function runExistingWithCentral(t, { central, state, log = '' }) {
  const bin = join(t.dir, 'central-bin');
  writeCommands(bin, { psql: CENTRAL_PSQL({ log }) });
  const env = t.fake.env({ CENTRAL_ADMIN_PASSWORD: central });
  return spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; read_existing_admin_password "$2" "$3"`, 'bash', script, t.root, t.atomRoot], {
    encoding: 'utf8', env: { ...env, PATH: `${bin}:${env.PATH}` },
  });
}

test('중앙 비밀번호가 .admin-password와 다르면 중앙 값을 쓴다', () => {
  const t = fixture();
  try {
    writeFileSync(join(t.root, '.admin-password'), 'OldAdminPass1\n');
    const result = runExistingWithCentral(t, { central: 'CentralPass9' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'CentralPass9');
  } finally { t.cleanup(); }
});

test('pendingOverwrites에 adminPassword가 있으면 .admin-password를 쓴다', () => {
  const t = fixture();
  try {
    writeFileSync(join(t.root, '.admin-password'), 'OldAdminPass1\n');
    writeFileSync(join(t.root, '.soulstream-install-state.json'), JSON.stringify({ choices: { pendingOverwrites: ['adminPassword'] } }));
    const log = join(t.dir, 'central-psql.log');
    const result = runExistingWithCentral(t, { central: 'CentralPass9', log });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'OldAdminPass1');
    assert.equal(existsSync(log), false);
  } finally { t.cleanup(); }
});

test('.env.orch가 없으면 psql이 실패하는 환경에서도 .admin-password 값을 돌려주고 psql을 부르지 않는다', () => {
  const t = fixture();
  try {
    rmSync(join(t.root, '.env.orch'));
    writeFileSync(join(t.root, '.admin-password'), 'SavedAdminPass1\n');
    const bin = join(t.dir, 'failing-central-bin');
    const called = join(t.dir, 'central-psql-called');
    writeCommands(bin, { psql: `printf called > "${called}"\nexit 3` });
    const env = t.fake.env();
    const result = spawnSync('bash', ['-c', `set -Eeuo pipefail; source "$1"; read_existing_admin_password "$2" "$3"`, 'bash', script, t.root, t.atomRoot], {
      encoding: 'utf8', env: { ...env, PATH: `${bin}:${env.PATH}` },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'SavedAdminPass1');
    assert.equal(existsSync(called), false);
    assert.ok(!t.fake.argv().includes('== sudo'));
  } finally { t.cleanup(); }
});
