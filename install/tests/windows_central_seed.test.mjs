import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { copyCommonFiles } from './support/common_files.mjs';
import { writeCommands } from './support/fixtures.mjs';
import { readExistingAdminPassword } from '../windows/database.mjs';
import { renderConfig, trimEnvFiles } from '../windows/render_config.mjs';
import { importCentralConfig } from '../windows/import_config.mjs';
import { readInstallChoices, recordPendingOverwrites } from '../windows/install_state.mjs';
import { buildContext } from '../windows/setup.mjs';

const PORTS = { orch: 5200, atom: 4200, worker: 4205, mcp: 4206, postgres: 5432 };
const SEED_MAP = { skill_catalog: '11111111-2222-4333-8444-555555555555', domain_catalog: null };
const envValue = (file, key) => readFileSync(file, 'utf8').split('\n').find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);

function rootFixture(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home'), root = join(home, 'soulstream');
  copyCommonFiles(root);
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
  writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
  return {
    dir, home, root,
    options: { platform: 'linux', home, root, backends: ['codex'], ports: PORTS, secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' } },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const ORCH = [
  'ENVIRONMENT=production', 'HOST=127.0.0.1', 'PORT=5200', 'DATABASE_URL=postgresql://u:p@127.0.0.1:5432/soulstream',
  'AUTH_BEARER_TOKEN=b', 'JWT_SECRET=j', 'SYSTEM_BEARER_TOKEN=s', 'DASHBOARD_ADMIN_PASSWORD=pass',
  'SOULSTREAM_PUBLIC_URL=http://127.0.0.1:5200', 'LEGACY_SERVICE_ACCESS=off', 'SKILL_CATALOG_NODE_ID=x',
  'MCP_EXTERNAL_INGRESS_ENABLED=false', 'DASHBOARD_USER_FOLDER_ACCESS=on', 'KEEP_UNKNOWN=yes',
].join('\n') + '\n';
const WORKER = [
  'ENVIRONMENT=production', 'HOST=127.0.0.1', 'PORT=4205', 'SOULSTREAM_NODE_ID=local', 'AUTH_BEARER_TOKEN=b',
  'EVENT_OUTBOX_DIR=/r/.local/event-outbox', 'AGENT_PROFILE_CACHE_PATH=/r/cache.json', 'MCP_INTERNAL_PORT=4206',
  'SOULSTREAM_BACKENDS=claude', 'JWT_SECRET=j', 'WORKTREE_PROJECTS_ROOT=/w/.projects',
  'CLAUDE_AUTH_TOKEN_PATH=/w/.claude/.credentials.json', 'CLAUDE_ACCOUNTS_DIR=/w/.claude-accounts',
  'CLAUDE_SHARED_HOME_DIR=/w', 'CLAUDE_CONFIG_DIR=/w/.claude', 'CODEX_HOME=/w/.codex',
  'CLAUDE_CODE_EXECPATH=/x', 'DISABLE_AUTOUPDATER=1',
  'PORTABLE_LOCAL_MCP_AUTHORIZATION="Bearer b"', 'HANIEL_ORCH_VAULT_ENV_FILE=/v/env',
  'HANIEL_ORCH_VAULT_SECRET_PATH=/v/path', 'HANIEL_ORCH_VAULT_SECRET_KEY=vault-key', 'USER_WORKER=yes',
].join('\n') + '\n';

test('trimEnvFiles keeps bootstrap keys and unknown user keys and removes known keys per platform', () => {
  const t = rootFixture('windows-trim-');
  try {
    for (const platform of ['win32', 'linux']) {
      writeFileSync(join(t.root, '.env.orch'), ORCH);
      writeFileSync(join(t.root, '.env.soul-server-ts'), WORKER);
      trimEnvFiles({ platform, root: t.root });
      const orch = readFileSync(join(t.root, '.env.orch'), 'utf8');
      const worker = readFileSync(join(t.root, '.env.soul-server-ts'), 'utf8');
      for (const key of ['ENVIRONMENT', 'HOST', 'PORT', 'DATABASE_URL', 'AUTH_BEARER_TOKEN']) assert.ok(orch.includes(`${key}=`), `${platform} orch keeps ${key}`);
      for (const key of ['JWT_SECRET', 'SYSTEM_BEARER_TOKEN', 'DASHBOARD_ADMIN_PASSWORD', 'SOULSTREAM_PUBLIC_URL', 'LEGACY_SERVICE_ACCESS', 'SKILL_CATALOG_NODE_ID', 'MCP_EXTERNAL_INGRESS_ENABLED', 'DASHBOARD_USER_FOLDER_ACCESS']) assert.ok(!orch.includes(`${key}=`), `${platform} orch drops ${key}`);
      assert.ok(orch.includes('KEEP_UNKNOWN=yes'));
      for (const key of ['ENVIRONMENT', 'HOST', 'PORT', 'SOULSTREAM_NODE_ID', 'AUTH_BEARER_TOKEN', 'EVENT_OUTBOX_DIR', 'AGENT_PROFILE_CACHE_PATH', 'MCP_INTERNAL_PORT', 'PORTABLE_LOCAL_MCP_AUTHORIZATION', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'HANIEL_ORCH_VAULT_ENV_FILE', 'HANIEL_ORCH_VAULT_SECRET_PATH', 'HANIEL_ORCH_VAULT_SECRET_KEY']) assert.ok(worker.includes(`${key}=`), `${platform} worker keeps ${key}`);
      for (const key of ['SOULSTREAM_BACKENDS', 'JWT_SECRET', 'WORKTREE_PROJECTS_ROOT', 'CLAUDE_AUTH_TOKEN_PATH', 'CLAUDE_ACCOUNTS_DIR', 'CLAUDE_SHARED_HOME_DIR', 'CLAUDE_CODE_EXECPATH', 'DISABLE_AUTOUPDATER']) assert.ok(!worker.includes(`${key}=`), `${platform} worker drops ${key}`);
      if (platform === 'linux') {
        assert.equal(statSync(join(t.root, '.env.orch')).mode & 0o777, 0o600);
        assert.equal(statSync(join(t.root, '.env.soul-server-ts')).mode & 0o777, 0o600);
      }
      assert.ok(worker.includes('USER_WORKER=yes'));
    }
  } finally { t.cleanup(); }
});

test('renderConfig records choices, keeps them after the env is trimmed, and does not mistake a shrunk env for an old install', () => {
  const t = rootFixture('windows-state-');
  try {
    const options = { ...t.options, publicUrl: 'https://soul.example.com', atomPublicUrl: 'https://atom.example.com' };
    renderConfig(options);
    const stateFile = join(t.root, '.soulstream-install-state.json');
    assert.ok(existsSync(stateFile));
    const choices = JSON.parse(readFileSync(stateFile, 'utf8')).choices;
    assert.equal(choices.backends, 'codex');
    assert.equal(choices.publicUrl, 'https://soul.example.com');
    assert.equal(choices.corsAllowedOrigins, 'https://soul.example.com,http://127.0.0.1:5200,http://localhost:5200');
    assert.equal(choices.atomPublicUrl, 'https://atom.example.com');
    assert.equal(choices.legacyServiceAccess, 'off');
    assert.equal(choices.tailscaleAuthEnabled, false);
    assert.equal(choices.worktreeProjectsRoot, join(t.home, 'workspace', '.projects'));
    const orch = join(t.root, '.env.orch'), worker = join(t.root, '.env.soul-server-ts');
    const drop = (file, names) => writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter((line) => !names.some((key) => line.startsWith(`${key}=`))).join('\n'));
    drop(orch, ['SOULSTREAM_PUBLIC_URL', 'CORS_ALLOWED_ORIGINS', 'ATOM_PUBLIC_URL', 'LEGACY_SERVICE_ACCESS']);
    drop(worker, ['SOULSTREAM_BACKENDS', 'WORKTREE_PROJECTS_ROOT']);
    const noBackends = { ...t.options };
    delete noBackends.backends;
    const result = renderConfig(noBackends);
    assert.equal(result.warnings.length, 0);
    assert.equal(envValue(orch, 'SOULSTREAM_PUBLIC_URL'), 'https://soul.example.com');
    assert.equal(envValue(orch, 'CORS_ALLOWED_ORIGINS'), 'https://soul.example.com,http://127.0.0.1:5200,http://localhost:5200');
    assert.equal(envValue(orch, 'ATOM_PUBLIC_URL'), 'https://atom.example.com');
    assert.equal(envValue(orch, 'LEGACY_SERVICE_ACCESS'), 'off');
    assert.equal(envValue(worker, 'SOULSTREAM_BACKENDS'), 'codex');
    assert.equal(envValue(worker, 'WORKTREE_PROJECTS_ROOT'), join(t.home, 'workspace', '.projects'));
  } finally { t.cleanup(); }
});

test('buildContext resolves omitted backends from the env or state and records explicit options', () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-context-'));
  try {
    const options = { 'install-root': dir, 'worker-port': '4205' };
    const ctx = buildContext(options, {});
    assert.deepEqual(ctx.backends, ['claude', 'codex']);
    assert.equal(ctx.backendsExplicit, false);
    assert.equal(ctx.publicUrlExplicit, false);
    assert.equal(ctx.adminPasswordExplicit, false);
    mkdirSync(join(dir, 'soulstream'), { recursive: true });
    writeFileSync(join(dir, '.soulstream-install-state.json'), JSON.stringify({ choices: { backends: 'codex' } }));
    assert.deepEqual(buildContext(options, {}).backends, ['codex']);
    writeFileSync(join(dir, 'soulstream', '.env.soul-server-ts'), 'SOULSTREAM_BACKENDS=claude\n');
    assert.deepEqual(buildContext(options, {}).backends, ['claude']);
    const explicit = buildContext({ ...options, backends: 'codex', 'public-url': 'https://soul.example.com', 'atom-public-url': 'https://atom.example.com', 'admin-password-file': 'pw' }, {});
    assert.deepEqual(explicit.backends, ['codex']);
    assert.equal(explicit.backendsExplicit, true);
    assert.equal(explicit.publicUrlExplicit, true);
    assert.equal(explicit.atomPublicUrlExplicit, true);
    assert.equal(explicit.adminPasswordExplicit, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('importCentralConfig uses pending overwrites from state, keeps them after a failed import, and clears them after success', () => {
  const t = rootFixture('windows-import-');
  try {
    const paths = { platform: 'win32', root: t.root, installRoot: t.root };
    const ctx = { platform: 'win32', soulDir: t.root, atomDir: join(t.dir, 'atom'), installRoot: t.root };
    recordPendingOverwrites(paths, ['publicUrl']);
    const failedCalls = [];
    const failedTrims = [];
    assert.throws(() => importCentralConfig(ctx, {
      run: (command, args, opts) => {
        failedCalls.push({ command, args, opts });
        if (opts?.input !== undefined) throw new Error('import failed');
        return '{"nodeId":"local"}';
      },
      trim: (input) => failedTrims.push(input),
    }), /import failed/);
    assert.equal(failedCalls.length, 2);
    assert.deepEqual(failedTrims, []);
    assert.deepEqual(readInstallChoices(paths).pendingOverwrites, ['publicUrl']);

    const calls = [];
    const trims = [];
    const summary = importCentralConfig(ctx, {
      run: (command, args, opts) => {
        calls.push({ command, args, opts });
        return calls.length === 1 ? '{"nodeId":"local"}' : '{"centralSeeded":true}';
      },
      trim: (input) => trims.push(input),
    });
    assert.equal(summary, '{"centralSeeded":true}');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args.slice(-2), ['--env-file', join(t.root, '.env.soul-server-ts')]);
    assert.ok(calls[0].args.some((arg) => arg.endsWith('extract_worker_runtime_seed.ts')));
    assert.equal(calls[1].opts.input, '{"nodeId":"local"}');
    for (const flag of ['--import-env', '--worker-seed-stdin', '--overwrite-public-url']) assert.ok(calls[1].args.includes(flag), flag);
    for (const flag of ['--overwrite-atom-public-url', '--overwrite-backends', '--overwrite-admin-password', '--admin-password-env-file']) assert.ok(!calls[1].args.includes(flag), flag);
    assert.deepEqual(trims, [{ platform: 'win32', root: t.root }]);
    assert.equal(readInstallChoices(paths).pendingOverwrites, undefined);

    const laterCalls = [];
    importCentralConfig(ctx, {
      run: (command, args, opts) => {
        laterCalls.push({ command, args, opts });
        return laterCalls.length === 1 ? '{"nodeId":"local"}' : '{"centralSeeded":true}';
      },
      trim: () => {},
    });
    assert.ok(!laterCalls[1].args.some((arg) => arg.startsWith('--overwrite-')));
  } finally { t.cleanup(); }
});


const CENTRAL_PSQL = `q=""
while (($#)); do
  if [[ "$1" == -c ]]; then q=$2; shift 2; else shift; fi
done
case "$q" in
  *pg_database*) printf '1\\n' ;;
  *"to_regclass('public.system_settings')"*) printf 't\\n' ;;
  *central_runtime_config*) printf '%s\\n' "$CENTRAL_ADMIN_PASSWORD" ;;
esac`;

test('중앙 비밀번호가 .admin-password와 다르면 중앙 값을 쓴다', () => {
  const t = rootFixture('windows-central-password-');
  try {
    writeFileSync(join(t.root, '.env.orch'), ORCH);
    writeFileSync(join(t.root, '.admin-password'), 'OldAdminPass1\n');
    const bin = join(t.dir, 'pg-bin');
    writeCommands(bin, { 'psql.exe': CENTRAL_PSQL });
    const previous = process.env.CENTRAL_ADMIN_PASSWORD;
    process.env.CENTRAL_ADMIN_PASSWORD = 'CentralPass9';
    try {
      const ctx = { platform: 'win32', soulDir: t.root, atomDir: join(t.home, 'atom'), installRoot: t.home, ports: PORTS, pgBin: bin, postgresPassword: 'pg' };
      assert.equal(readExistingAdminPassword(ctx), 'CentralPass9');
    } finally {
      if (previous === undefined) delete process.env.CENTRAL_ADMIN_PASSWORD; else process.env.CENTRAL_ADMIN_PASSWORD = previous;
    }
  } finally { t.cleanup(); }
});
