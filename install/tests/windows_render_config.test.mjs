import { test } from 'node:test';
import { databaseReleaseSuccess, serializeDatabaseReleaseResult } from '../../packages/db-schema/scripts/database-release-result.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { createFakeCommands } from './support/fake_commands.mjs';
import { copyCommonFiles } from './support/common_files.mjs';
import { atomEnvLines } from '../windows/atom.mjs';
import { originOption } from '../windows/lib.mjs';
import { renderConfig, renderEnvFiles } from '../windows/render_config.mjs';
import { PAS } from './support/default_agents.mjs';

const script = resolve('install/install.sh');
const SEED_MAP = { skill_catalog: '11111111-2222-4333-8444-555555555555', domain_catalog: null, common_rules: '22222222-2222-4333-8444-555555555555', codex_rules: '33333333-2222-4333-8444-555555555555', claude_common_rules: 'not-a-uuid' };
const PORTS = { orch: 5200, atom: 4200, worker: 4205, mcp: 4206, postgres: 5432 };
const OUTPUTS = ['.env.orch', '.env.soul-server-ts', 'config/mcp-registry.yaml', 'config/mcp-profiles.yaml', 'config/.installer-managed.sha256'];

const envValue = (file, key) => readFileSync(file, 'utf8').split('\n').find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);

function bashRender(home, root, backends, fake) {
  const run = spawnSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; BACKENDS="$4"; setup_secrets "$3" "$2/atom"; render_config "$2" "$3"', 'bash', script, home, root, backends], { encoding: 'utf8', env: fake.env() });
  assert.equal(run.status, 0, run.stderr);
}

{
  test(`database preflight preserves installer fields while redacting system access`, () => {
    const env = { SYSTEM_BEARER_TOKEN: 'fixture-system-credential', AUTH_BEARER_TOKEN: 'fixture-credential' };
    const journalPath = 'geoffrey/database-release.json';
    const result = databaseReleaseSuccess(env, {
      operation: 'upgrade', phase: 'preflight', status: 'preflight_complete', journalPath,
      extra: { pending_count: 1, pending_additive_only: true, diagnostic: env.SYSTEM_BEARER_TOKEN },
    });
    const plan = JSON.parse(serializeDatabaseReleaseResult(result, env));
    assert.equal(plan.operation, 'upgrade');
    assert.equal(plan.pending_additive_only, true);
    assert.equal(plan.schema_version, 'soulstream.database-release.v1');
    assert.equal(plan.journal_path, journalPath);
    assert.equal(plan.diagnostic, '[redacted]');
  });
}

function snapshot(home, root) {
  const files = Object.fromEntries(OUTPUTS.map((name) => [name, readFileSync(join(root, name))]));
  files['workspace/AGENTS.md'] = readFileSync(join(home, 'workspace', 'AGENTS.md'));
  files['workspace/CLAUDE.md link'] = Buffer.from(readlinkSync(join(home, 'workspace', 'CLAUDE.md')));
  return files;
}

test('the Node renderer writes the same bytes as bash render_config on linux', () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-render-eq-')), home = join(dir, 'home'), root = join(home, 'soulstream');
  try {
    const fake = createFakeCommands(dir);
    copyCommonFiles(root);
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
    writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
    for (const backends of ['claude,codex', 'codex', 'claude', 'antigravity', 'claude,codex,antigravity']) {
      bashRender(home, root, backends, fake);
      const expected = snapshot(home, root);
      const orch = join(root, '.env.orch');
      const secrets = {
        systemToken: envValue(orch, 'SYSTEM_BEARER_TOKEN'),
        bearer: envValue(orch, 'AUTH_BEARER_TOKEN'),
        jwt: envValue(orch, 'JWT_SECRET'),
        dbPassword: /^postgresql:\/\/soulstream:([^@]+)@/.exec(envValue(orch, 'DATABASE_URL'))[1],
        adminPassword: envValue(orch, 'DASHBOARD_ADMIN_PASSWORD'),
      };
      for (const name of OUTPUTS) rmSync(join(root, name));
      rmSync(join(home, 'workspace', 'AGENTS.md'));
      rmSync(join(home, 'workspace', 'CLAUDE.md'));
      const result = renderConfig({ platform: 'linux', home, root, backends: backends.split(','), ports: PORTS, secrets });
      assert.deepEqual(result.seedWarnings, ['atom seed map: ignored invalid value for claude_common_rules']);
      const actual = snapshot(home, root);
      for (const name of Object.keys(expected)) assert.ok(actual[name].equals(expected[name]), `${backends}: ${name}`);
    }
    assert.ok(lstatSync(join(home, 'workspace', 'CLAUDE.md')).isSymbolicLink());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a second render keeps what you edited and the secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-render-keep-')), home = join(dir, 'home'), root = join(home, 'soulstream');
  try {
    copyCommonFiles(root);
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
    writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
    const options = { platform: 'linux', home, root, backends: ['claude', 'codex'], ports: PORTS, secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' } };
    renderConfig(options);
    writeFileSync(join(root, '.env.orch'), `${readFileSync(join(root, '.env.orch'), 'utf8')}CUSTOM_LEGACY_SETTING=x\n`);
    writeFileSync(join(root, 'config', 'mcp-profiles.yaml'), 'profiles: []\n');
    const second = renderConfig(options);
    assert.equal(envValue(join(root, '.env.orch'), 'CUSTOM_LEGACY_SETTING'), 'x');
    assert.equal(readFileSync(join(root, '.env.orch'), 'utf8').split('\n').filter((l) => l.startsWith('PORT=')).length, 1);
    assert.equal(readFileSync(join(root, 'config', 'mcp-profiles.yaml'), 'utf8'), 'profiles: []\n');
    assert.ok(existsSync(join(root, 'config', 'mcp-profiles.yaml.installer-new')));
    assert.equal(second.warnings.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the Node renderer needs no model catalog, writes no agents.yaml and points at the default PAS and its MCP profile', () => {
  const t = publicUrlRoot('windows-render-no-catalog-');
  try {
    rmSync(join(t.root, 'packages'), { recursive: true, force: true });
    renderConfig({ ...t.options, backends: ['codex', 'claude'] });
    assert.equal(envValue(t.orch, 'DEFAULT_PAS_AGENT_ID'), PAS.agent_id);
    writeFileSync(t.orch, readFileSync(t.orch, 'utf8').replace(/^DEFAULT_PAS_AGENT_ID=.*$/m, 'DEFAULT_PAS_AGENT_ID=codex-default'));
    renderConfig({ ...t.options, backends: ['codex', 'claude'] });
    assert.equal(envValue(t.orch, 'DEFAULT_PAS_AGENT_ID'), PAS.agent_id);
    assert.ok(readFileSync(join(t.root, 'config', 'mcp-profiles.yaml'), 'utf8')
      .includes(`  - id: ${PAS.profile.mcp_profile}\n    name: PAS\n    mcp_servers: [soulstream, atom]\n`));
    assert.equal(envValue(join(t.root, '.env.soul-server-ts'), 'AGENTS_CONFIG_PATH'), join(t.root, 'config', 'agents.yaml'));
    assert.ok(!existsSync(join(t.root, 'config', 'agents.yaml')));
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('the win32 render uses Windows paths, no process runner and no agy', () => {
  const root = 'C:\\Users\\Jane Doe\\AppData\\Local\\Soulstream\\soulstream';
  const workspace = 'C:\\Users\\Jane Doe\\AppData\\Local\\Soulstream\\workspace';
  const home = 'C:\\Users\\Jane Doe';
  const agentHome = 'C:\\Users\\Jane Doe\\AppData\\Local\\Soulstream\\agent-home';
  const { orch, worker } = renderEnvFiles({
    platform: 'win32', home, root, workspace, agentHome, path: win32, ports: { ...PORTS, worker: 4305, mcp: 4306 },
    secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' }, atomApiKey: 'k', backends: ['claude', 'codex'], nodes: {},
  });
  assert.ok(worker.includes('SESSION_ISOLATION_MODE=off'));
  assert.ok(worker.includes('SOUL_RUNNER_PROCESS_ENABLED=false'));
  assert.ok(worker.includes('PORT=4305') && worker.includes('MCP_INTERNAL_PORT=4306'));
  assert.ok(worker.includes(`AGENTS_CONFIG_PATH=${root}\\config\\agents.yaml`));
  assert.ok(worker.includes(`WORKTREE_PROJECTS_ROOT=${workspace}\\.projects`));
  for (const line of [
    `CLAUDE_ACCOUNTS_DIR=${agentHome}\\.claude-accounts`,
    `CLAUDE_SHARED_HOME_DIR=${agentHome}`,
    `CLAUDE_CONFIG_DIR=${agentHome}\\.claude`,
    `CLAUDE_AUTH_TOKEN_PATH=${agentHome}\\.claude\\.credentials.json`,
    `CODEX_HOME=${agentHome}\\.codex`,
  ]) assert.ok(worker.includes(line), line);
  assert.ok(!worker.some((line) => line.includes(`=${home}\\.`)), 'no worker path points into the user home');
  assert.ok(orch.includes(`DASHBOARD_DIR=${root}\\unified-dashboard\\dist`));
  assert.ok(![...orch, ...worker].some((line) => /AGY|SOUL_RUNNER_(STATE|ARTIFACT|RELEASES)/.test(line)));
  assert.ok(orch.includes('ATOM_PUBLIC_URL=http://127.0.0.1:4200'));
  const withoutAtomDashboard = renderEnvFiles({
    platform: 'win32', home, root, workspace, agentHome, path: win32, ports: PORTS, atomDashboard: false,
    secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' }, atomApiKey: 'k', backends: ['claude'], nodes: {},
  });
  assert.ok(withoutAtomDashboard.orch.includes('ATOM_PUBLIC_URL='));
});

test('the Node renderer owns AGENT_COMMON_FILES_DIR, syncs the bundle and keeps user skill folders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-render-bundle-')), home = join(dir, 'home'), root = join(home, 'soulstream');
  try {
    copyCommonFiles(root);
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
    writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
    const options = { platform: 'linux', home, root, backends: ['claude'], ports: PORTS, secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' } };
    renderConfig(options);
    const bundleDir = join(root, '.local', 'agent-common');
    assert.equal(envValue(join(root, '.env.soul-server-ts'), 'AGENT_COMMON_FILES_DIR'), bundleDir);
    const checker = join(bundleDir, 'skills', 'html-make', 'scripts', 'check-ui-css.mjs');
    assert.ok(readFileSync(checker).equals(readFileSync(resolve('scripts/check-ui-css.mjs'))));
    for (const sub of ['.projects', '.local/tmp', '.local/artifacts']) assert.ok(existsSync(join(home, 'workspace', sub)), sub);

    mkdirSync(join(bundleDir, 'skills', 'my-custom'), { recursive: true });
    writeFileSync(join(bundleDir, 'skills', 'my-custom', 'run.mjs'), 'console.log("mine");\n');
    writeFileSync(checker, '// edited\n');
    const updated = Buffer.concat([readFileSync(resolve('scripts/check-ui-css.mjs')), Buffer.from('// next revision\n')]);
    writeFileSync(join(root, 'scripts', 'check-ui-css.mjs'), updated);
    renderConfig(options);
    assert.equal(readFileSync(join(bundleDir, 'skills', 'my-custom', 'run.mjs'), 'utf8'), 'console.log("mine");\n');
    assert.ok(readFileSync(checker).equals(updated), 'the installed checker follows the checkout script');
    assert.equal(readFileSync(join(home, 'workspace', 'AGENTS.md'), 'utf8').includes('$AGENT_COMMON_FILES_DIR/skills/<skill>/'), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the win32 render writes the bundle folder next to the other state folders', () => {
  const root = 'C:\\Users\\Jane Doe\\AppData\\Local\\Soulstream\\soulstream';
  const { worker } = renderEnvFiles({
    platform: 'win32', home: 'C:\\Users\\Jane Doe', root, workspace: 'C:\\Users\\Jane Doe\\AppData\\Local\\Soulstream\\workspace',
    agentHome: 'C:\\Users\\Jane Doe\\AppData\\Local\\Soulstream\\agent-home', path: win32, ports: PORTS,
    secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' }, atomApiKey: 'k', backends: ['claude'], nodes: {},
  });
  assert.ok(worker.includes(`AGENT_COMMON_FILES_DIR=${root}\\.local\\agent-common`));
});

test('the render and the bundle copy work under a root path with spaces and Hangul', () => {
  const dir = mkdtempSync(join(tmpdir(), '소울 스트림 시험 ')), home = join(dir, 'home dir'), root = join(home, '소울 스트림 시험', 'soulstream');
  try {
    copyCommonFiles(root);
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
    writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
    renderConfig({ platform: 'linux', home, root, backends: ['claude'], ports: PORTS, secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' } });
    const bundleDir = join(root, '.local', 'agent-common');
    assert.equal(envValue(join(root, '.env.soul-server-ts'), 'AGENT_COMMON_FILES_DIR'), bundleDir);
    assert.ok(readFileSync(join(bundleDir, 'skills', 'html-make', 'scripts', 'check-ui-css.mjs')).equals(readFileSync(resolve('scripts/check-ui-css.mjs'))));
    assert.ok(existsSync(join(bundleDir, 'skills', 'html-make', 'scripts', 'ui-css-check.config.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const PUBLIC = 'http://127.0.0.1:15200', ATOM_PUBLIC = 'http://127.0.0.1:14200';

function publicUrlRoot(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix)), home = join(dir, 'home'), root = join(home, 'soulstream');
  copyCommonFiles(root);
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
  writeFileSync(join(root, '.atom-api-key'), 'test-atom-api-key\n');
  return { dir, home, root, orch: join(root, '.env.orch'), options: { platform: 'linux', home, root, backends: ['codex'], ports: PORTS, secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' } } };
}

test('the win32 render writes the public addresses it is given', () => {
  const root = 'C:\\Soulstream\\soulstream';
  const { orch } = renderEnvFiles({
    platform: 'win32', home: 'C:\\Users\\Jane', root, workspace: 'C:\\Soulstream\\workspace', agentHome: 'C:\\Soulstream\\agent-home', path: win32, ports: PORTS,
    secrets: { bearer: 'b', jwt: 'j', dbPassword: 'd', adminPassword: 'adminpass1' }, atomApiKey: 'k', backends: ['codex'], nodes: {}, publicUrl: PUBLIC, atomPublicUrl: ATOM_PUBLIC,
  });
  assert.ok(orch.includes(`SOULSTREAM_PUBLIC_URL=${PUBLIC}`));
  assert.ok(orch.includes(`ATOM_PUBLIC_URL=${ATOM_PUBLIC}`));
  assert.ok(orch.includes('ATOM_SERVER_URL=http://127.0.0.1:4200'));
  const origins = orch.find((line) => line.startsWith('CORS_ALLOWED_ORIGINS=')).split('=')[1].split(',');
  assert.ok(origins.includes(PUBLIC) && origins.includes('http://127.0.0.1:5200'), origins.join(','));
  assert.equal(new Set(origins).size, origins.length);
});

test('the renderer writes the installation language to .env.orch', () => {
  const t = publicUrlRoot('windows-render-lang-');
  try {
    renderConfig({ ...t.options, lang: 'en' });
    assert.equal(envValue(t.orch, 'SOULSTREAM_INSTALL_LANGUAGE'), 'en');
    renderConfig({ ...t.options, lang: 'en' });
    assert.equal(readFileSync(t.orch, 'utf8').split('\n').filter((l) => l.startsWith('SOULSTREAM_INSTALL_LANGUAGE=')).length, 1);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('a second render without the options keeps the addresses a person edited', () => {
  const t = publicUrlRoot('windows-render-urls-');
  try {
    renderConfig(t.options);
    assert.equal(envValue(t.orch, 'SOULSTREAM_PUBLIC_URL'), 'http://127.0.0.1:5200');
    const edited = readFileSync(t.orch, 'utf8')
      .replace(/^SOULSTREAM_PUBLIC_URL=.*$/m, 'SOULSTREAM_PUBLIC_URL=https://soul.example.com')
      .replace(/^CORS_ALLOWED_ORIGINS=.*$/m, 'CORS_ALLOWED_ORIGINS=https://soul.example.com')
      .replace(/^ATOM_PUBLIC_URL=.*$/m, 'ATOM_PUBLIC_URL=https://atom.example.com');
    writeFileSync(t.orch, edited);
    renderConfig(t.options);
    assert.equal(envValue(t.orch, 'SOULSTREAM_PUBLIC_URL'), 'https://soul.example.com');
    assert.equal(envValue(t.orch, 'CORS_ALLOWED_ORIGINS'), 'https://soul.example.com');
    assert.equal(envValue(t.orch, 'ATOM_PUBLIC_URL'), 'https://atom.example.com');
    renderConfig({ ...t.options, publicUrl: PUBLIC });
    assert.equal(envValue(t.orch, 'SOULSTREAM_PUBLIC_URL'), PUBLIC);
    assert.equal(envValue(t.orch, 'ATOM_PUBLIC_URL'), 'https://atom.example.com');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('the installer accepts an origin as a public address and refuses anything else', () => {
  assert.equal(originOption({ 'public-url': PUBLIC }, 'public-url'), PUBLIC);
  assert.equal(originOption({}, 'public-url'), '');
  for (const value of [`${PUBLIC}/path`, `${PUBLIC}/`, 'ftp://x', '']) {
    assert.throws(() => originOption({ 'public-url': value }, 'public-url'), /--public-url/, value);
  }
});

test('the atom env lines use the option, else the FRONTEND_URL already in atom .env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-atom-env-'));
  try {
    const atomDir = join(dir, 'atom');
    mkdirSync(atomDir);
    const ctx = { atomDir, ports: PORTS };
    assert.ok(atomEnvLines(ctx, { bearer: 'test-bearer' }, true).includes('AUTH_BEARER_TOKEN=test-bearer'));
    assert.ok(atomEnvLines(ctx, { bearer: 'test-bearer' }, true).includes(`SOULSTREAM_ORCH_URL=http://127.0.0.1:${PORTS.orch}`));
    const secrets = { dbPassword: 'd', atomJwt: 'j', adminPassword: 'adminpass1' };
    const frontend = (c) => atomEnvLines(c, secrets, true).find((line) => line.startsWith('FRONTEND_URL='));
    assert.equal(frontend(ctx), 'FRONTEND_URL=http://127.0.0.1:4200');
    assert.equal(frontend({ ...ctx, atomPublicUrl: ATOM_PUBLIC }), `FRONTEND_URL=${ATOM_PUBLIC}`);
    writeFileSync(join(atomDir, '.env'), 'FRONTEND_URL=https://atom.example.com\n');
    assert.equal(frontend(ctx), 'FRONTEND_URL=https://atom.example.com');
    assert.equal(frontend({ ...ctx, atomPublicUrl: ATOM_PUBLIC }), `FRONTEND_URL=${ATOM_PUBLIC}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('upgrade preserves the switch and keeps the system token', () => {
  const { dir, orch, options } = publicUrlRoot('install-legacy-');
  try {
    renderConfig(options);
    const token = envValue(orch, 'SYSTEM_BEARER_TOKEN');
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal(envValue(orch, 'LEGACY_SERVICE_ACCESS'), 'off');
    // An old installer left no state file: without the key the existing env counts as a legacy install.
    rmSync(join(options.root, '.soulstream-install-state.json'), { force: true });
    rmSync(join(options.root, '.local', 'install-state.json'), { force: true });
    writeFileSync(orch, readFileSync(orch, 'utf8').replace(/^LEGACY_SERVICE_ACCESS=.*\n/m, ''));
    renderConfig(options);
    assert.equal(envValue(orch, 'SYSTEM_BEARER_TOKEN'), token);
    assert.equal(envValue(orch, 'LEGACY_SERVICE_ACCESS'), 'on');
    renderConfig(options);
    assert.equal(envValue(orch, 'LEGACY_SERVICE_ACCESS'), 'on');
    assert.equal(envValue(join(options.root, '.env.soul-server-ts'), 'SYSTEM_BEARER_TOKEN'), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
