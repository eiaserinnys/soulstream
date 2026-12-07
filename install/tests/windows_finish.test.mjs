import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installSummary, waitAndCreateWorkspace } from '../windows/finish.mjs';
import { readInstallerText } from '../seed/locales/installer-text.mjs';

const COOKIE = 'soul_dashboard_auth=fake-finish-session';
const SEED_NODE = '00000000-aaaa-4bbb-8ccc-000000000001';
const PAS = JSON.parse(readFileSync(new URL('../seed/default-pas-agent.json', import.meta.url), 'utf8'));
const PAS_PATH = `/api/agent-profiles/${PAS.agent_id}`;
const PAS_CONTEXTS = PAS.atom_contexts.filter((item) => item !== '{backend_rules}').map((item) => item.split(':'));
const SEED_MAP = Object.fromEntries(PAS_CONTEXTS.map(([name], i) => [name, `00000000-aaaa-4bbb-8ccc-0000000001${String(i).padStart(2, '0')}`]));
SEED_MAP.common_rules = SEED_NODE;

async function startFakeOrch({ profileStatus, existing = [] } = {}) {
  const requests = [];
  const folders = [];
  const profiles = new Map(existing.map((id) => [id, {}]));
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const path = new URL(req.url, 'http://fake').pathname;
    requests.push({ method: req.method, path, body });
    const send = (status, payload, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(payload)); };
    if (req.method === 'GET' && (path === '/api/health' || path === '/health')) return send(200, { ok: true });
    if (req.method === 'GET' && path === '/api/nodes') return send(200, { nodes: [{ nodeId: 'local', connected: true }] });
    if (req.method === 'POST' && path === '/api/auth/password-login') return send(200, { ok: true }, { 'set-cookie': `${COOKIE}; Path=/; HttpOnly` });
    if (req.headers.cookie !== COOKIE) return send(401, {});
    if (path === '/api/folders') {
      if (req.method === 'POST') { folders.push({ id: 'folder-work-1', name: '작업실' }); return send(201, {}); }
      return send(200, { folders });
    }
    if (path.startsWith('/api/agent-profiles/') && req.method === 'PUT') {
      if (path.endsWith('/portrait')) return send(200, {});
      if (profileStatus) return send(profileStatus, {});
      const id = path.slice('/api/agent-profiles/'.length);
      if (profiles.has(id)) return send(409, { code: 'agent_profile_version_conflict' });
      profiles.set(id, JSON.parse(body));
      return send(201, {});
    }
    return send(404, {});
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  return { port: server.address().port, requests, profiles, close: () => new Promise((resolvePromise) => server.close(resolvePromise)) };
}

function context(dir, port) {
  const soulDir = join(dir, 'soulstream');
  mkdirSync(join(soulDir, 'config'), { recursive: true });
  writeFileSync(join(soulDir, 'config', '.atom-seed-map.json'), JSON.stringify(SEED_MAP));
  mkdirSync(join(dir, 'logs'), { recursive: true });
  writeFileSync(join(soulDir, '.admin-password'), 'adminpass1\n');
  writeFileSync(join(soulDir, '.env.orch'), 'AUTH_BEARER_TOKEN=bearer\n');
  return { soulDir, logsDir: join(dir, 'logs'), backends: ['claude', 'codex'], workspace: join(dir, 'workspace'), ports: { orch: port, worker: port } };
}

const writes = (orch) => orch.requests.filter((request) => request.method !== 'GET' && /^\/api\/(agent-profiles|recurring-jobs)/.test(request.path));

test('finish creates the workspace folder, one default agent per backend and the default PAS, and a rerun writes nothing over them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch();
  try {
    const ctx = context(dir, orch.port);
    await waitAndCreateWorkspace(ctx);
    const expected = (backend, name) => ({
      method: 'PUT',
      path: `/api/agent-profiles/${backend}-default`,
      body: {
        expected_version: null, name, backend, mcp_profile: 'default',
        node_bindings: [{ node_id: 'local', workspace_dir: ctx.workspace }],
        atom_contexts: [{ node_id: SEED_NODE, depth: 5, titles_only: false, include_ids: false }],
      },
    });
    const pas = {
      method: 'PUT',
      path: PAS_PATH,
      body: {
        expected_version: null, name: PAS.name.ko, backend: 'claude', mcp_profile: PAS.mcp_profile, context_scope: PAS.context_scope,
        claude_auto_memory_enabled: PAS.claude_auto_memory_enabled, disallowed_tools: PAS.disallowed_tools,
        node_bindings: [{ node_id: 'local', workspace_dir: ctx.workspace }],
        atom_contexts: PAS_CONTEXTS.map(([name, depth]) => (depth === 'index'
          ? { node_id: SEED_MAP[name], depth: 1, titles_only: false, mode: 'index' }
          : { node_id: SEED_MAP[name], depth: Number(depth), titles_only: false, include_ids: false })),
      },
    };
    const portrait = {
      method: 'PUT',
      path: `${PAS_PATH}/portrait`,
      body: { data_base64: readFileSync(new URL(`../${PAS.portrait.path}`, import.meta.url)).toString('base64'), mime: PAS.portrait.mime },
    };
    assert.deepEqual(writes(orch).map(({ method, path, body }) => ({ method, path, body: JSON.parse(body) })),
      [expected('claude', 'Claude'), expected('codex', 'Codex'), pas, portrait]);
    const original = structuredClone([...orch.profiles]);
    await waitAndCreateWorkspace(ctx);
    assert.equal(writes(orch).length, 7);
    assert.equal(orch.profiles.size, 3);
    assert.deepEqual([...orch.profiles], original);
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('finish keeps going when the server refuses a default agent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch({ profileStatus: 422 });
  try {
    await waitAndCreateWorkspace(context(dir, orch.port));
    assert.equal(writes(orch).length, 3);
    assert.equal(orch.profiles.size, 0);
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('finish leaves an existing default PAS profile alone and uploads no portrait', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch({ existing: [PAS.agent_id] });
  try {
    await waitAndCreateWorkspace(context(dir, orch.port));
    assert.deepEqual(writes(orch).map((write) => write.path),
      ['/api/agent-profiles/claude-default', '/api/agent-profiles/codex-default', PAS_PATH]);
    assert.deepEqual(orch.profiles.get(PAS.agent_id), {});
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('finish preserves central agents across reruns when agents.yaml exists', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch();
  try {
    const ctx = context(dir, orch.port);
    writeFileSync(join(ctx.soulDir, 'config', 'agents.yaml'), 'agents:\n  - id: agent-a\n');
    await waitAndCreateWorkspace(ctx);
    const original = structuredClone([...orch.profiles]);
    await waitAndCreateWorkspace(ctx);
    assert.equal(writes(orch).length, 7);
    assert.equal(orch.profiles.size, 3);
    assert.deepEqual([...orch.profiles], original);
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

const LANGUAGES = ['ko', 'en', 'ja', 'zh-Hans'];
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(',');

const summaryData = {
  head: 'abc123def456',
  backends: ['claude', 'codex'],
  soulstreamUrl: 'http://127.0.0.1:5200',
  atomUrl: 'http://127.0.0.1:4200',
  atomDashboard: true,
  adminPasswordFile: 'C:\\Soul\\soulstream\\.admin-password',
  notes: [],
  confirmed: true,
  removeCommand: "& ([scriptblock]::Create((irm 'https://example.invalid/uninstall-windows.ps1')))",
};

test('the install summary in ja uses the ja table, names the admin password file and has no English sentence frame', () => {
  const table = readInstallerText('ja').finish;
  const text = installSummary('ja', summaryData).join('\n');
  assert.ok(text.includes(table.remove), 'the removal sentence comes from the ja table');
  assert.ok(text.includes(table.presetsConfirmed), 'the preset sentence comes from the ja table');
  assert.ok(text.includes(summaryData.adminPasswordFile));
  assert.match(text, /\p{Script=Hiragana}/u);
  for (const english of ['Password for both', 'Installed ', 'To remove it', 'Login:', 'Model presets are confirmed']) {
    assert.ok(!text.includes(english), `English frame "${english}" must not appear`);
  }
});

test('the four installer tables have the same finish keys and placeholders', () => {
  const [first, ...others] = LANGUAGES.map((lang) => readInstallerText(lang).finish);
  assert.ok(Object.keys(first).length > 0);
  for (const table of others) {
    assert.deepEqual(Object.keys(table).sort(), Object.keys(first).sort());
    for (const key of Object.keys(first)) assert.equal(placeholders(table[key]), placeholders(first[key]), key);
  }
});
