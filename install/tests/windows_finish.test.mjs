import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installSummary, waitAndCreateWorkspace } from '../windows/finish.mjs';
import { readInstallerText } from '../seed/locales/installer-text.mjs';
import { NODE_RESOURCE_PRESETS, PAS, atomContext, dailyReviewWrite, eligibleAgents, expectedAgentWrites, nodeResourceAutomationWrites, profilePath, seedNodes } from './support/default_agents.mjs';

const COOKIE = 'soul_dashboard_auth=fake-finish-session';
const SEED_NODE = '00000000-aaaa-4bbb-8ccc-000000000001';
const SEED_MAP = seedNodes({ common_rules: SEED_NODE });
const BACKEND_AGENTS = ['/api/agent-profiles/claude-default', '/api/agent-profiles/codex-default'];

async function startFakeOrch({ profileStatus, existing = [], jobStatuses = [], automationRuleStatuses = [], automationRuleDrop = false, passwordEnabled = true, passwordStatusCode = 200 } = {}) {
  const requests = [];
  const folders = [];
  const profiles = new Map(existing.map((id) => [id, {}]));
  const jobs = new Map();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const path = new URL(req.url, 'http://fake').pathname;
    requests.push({ method: req.method, path, body });
    const send = (status, payload, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(payload)); };
    if (req.method === 'GET' && (path === '/api/health' || path === '/health')) return send(200, { ok: true });
    if (req.method === 'GET' && path === '/api/nodes') return send(200, { nodes: [{ nodeId: 'local', connected: true }] });
    if (req.method === 'GET' && path === '/api/internal/auth/password-status') return req.headers.authorization === 'Bearer bearer' ? send(passwordStatusCode, { password_login_enabled: passwordEnabled }) : send(401, {});
    if (req.method === 'POST' && path === '/api/auth/password-login') return passwordEnabled ? send(200, { ok: true }, { 'set-cookie': `${COOKIE}; Path=/; HttpOnly` }) : send(404, {});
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
      return send(200, {});
    }
    if (path === '/api/recurring-jobs' && req.method === 'POST') {
      const status = jobStatuses.shift() ?? 201;
      if (status >= 300) return send(status, {});
      const job = JSON.parse(body);
      if (!jobs.has(job.idempotencyKey)) jobs.set(job.idempotencyKey, job);
      return send(status, { job: jobs.get(job.idempotencyKey) });
    }
    if (path === '/api/settings/automation/rules' && req.method === 'POST') {
      if (automationRuleDrop) { req.socket.destroy(); return; }
      return send(automationRuleStatuses.shift() ?? 201, {});
    }
    return send(404, {});
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  return { port: server.address().port, requests, profiles, jobs, close: () => new Promise((resolvePromise) => server.close(resolvePromise)) };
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
const automationRuleWrites = (orch) => orch.requests
  .filter((request) => request.method === 'POST' && request.path === '/api/settings/automation/rules')
  .map((request) => JSON.parse(request.body));
const agentWrites = (ctx) => expectedAgentWrites({ platform: 'win32', backends: ctx.backends, nodes: SEED_MAP, workspace: ctx.workspace });
const profilePaths = (ctx) => [...BACKEND_AGENTS, ...agentWrites(ctx).filter((write) => !write.path.endsWith('/portrait')).map((write) => write.path)];
const PROFILE_COUNT = BACKEND_AGENTS.length + eligibleAgents({ platform: 'win32', backends: ['claude', 'codex'], nodes: SEED_MAP }).length;

test('an upgrade with password login off waits for health and skips password-dependent setup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch({ passwordEnabled: false });
  try {
    await waitAndCreateWorkspace(context(dir, orch.port));
    assert.ok(orch.requests.some((request) => request.path === '/api/internal/auth/password-status'));
    assert.ok(!orch.requests.some((request) => request.path === '/api/auth/password-login'));
    assert.deepEqual(writes(orch), []);
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('an unreadable password status stops the finish step', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch({ passwordStatusCode: 503 });
  try {
    await assert.rejects(waitAndCreateWorkspace(context(dir, orch.port)), /Could not read password login status/);
    assert.ok(!orch.requests.some((request) => request.path === '/api/auth/password-login'));
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('finish creates the workspace folder, the backend agents, the default agent set and the paused daily review job, and a rerun writes nothing over them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch({ jobStatuses: [404] });
  try {
    const ctx = context(dir, orch.port);
    await waitAndCreateWorkspace(ctx);
    const expected = (backend, name, rules) => ({
      method: 'PUT',
      path: `/api/agent-profiles/${backend}-default`,
      body: {
        expected_version: null, name, backend, mcp_profile: 'default',
        node_bindings: [{ node_id: 'local', workspace_dir: ctx.workspace }],
        atom_contexts: [atomContext(SEED_MAP, 'common_rules', 5), atomContext(SEED_MAP, 'common_rules_extra', 'index'),
          atomContext(SEED_MAP, 'coding_common_rules', 5), atomContext(SEED_MAP, 'coding_common_rules_extra', 0), atomContext(SEED_MAP, rules, 5)]
          .filter((item) => item.node_id),
      },
    });
    // The worker announces a new central profile after a short delay, so the first job request may answer 404.
    const job = dailyReviewWrite('folder-work-1');
    assert.deepEqual(writes(orch).map(({ method, path, body }) => ({ method, path, body: JSON.parse(body) })),
      [expected('claude', 'Claude', 'claude_common_rules'), expected('codex', 'Codex', 'codex_rules'), ...agentWrites(ctx), job, job]);
    const expectedAutomation = nodeResourceAutomationWrites().map(({ body }) => body);
    assert.deepEqual(automationRuleWrites(orch), expectedAutomation);
    const original = structuredClone([...orch.profiles]);
    const first = writes(orch).length;
    const firstAutomation = automationRuleWrites(orch).length;
    await waitAndCreateWorkspace(ctx);
    assert.deepEqual(writes(orch).slice(first).map((write) => write.path), [...profilePaths(ctx), '/api/recurring-jobs']);
    assert.deepEqual(automationRuleWrites(orch).slice(firstAutomation), expectedAutomation);
    assert.equal(orch.profiles.size, PROFILE_COUNT);
    assert.deepEqual([...orch.profiles], original);
    assert.equal(orch.jobs.size, 1);
  } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('finish keeps going when the server refuses a default agent or the daily review job', async () => {
  for (const nodeResourceOptions of [
    { automationRuleStatuses: [422, 422, 422, 422, 422] },
    { automationRuleDrop: true },
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
    const orch = await startFakeOrch({ profileStatus: 422, jobStatuses: [422], ...nodeResourceOptions });
    try {
      const ctx = context(dir, orch.port);
      await waitAndCreateWorkspace(ctx);
      assert.deepEqual(writes(orch).map((write) => write.path), [...profilePaths(ctx), '/api/recurring-jobs']);
      assert.equal(automationRuleWrites(orch).length, NODE_RESOURCE_PRESETS.length);
      assert.equal(orch.profiles.size, 0);
      assert.equal(orch.jobs.size, 0);
    } finally { await orch.close(); rmSync(dir, { recursive: true, force: true }); }
  }
});

test('finish leaves an existing default PAS profile alone and uploads no portrait for it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-finish-'));
  const orch = await startFakeOrch({ existing: [PAS.agent_id] });
  try {
    const ctx = context(dir, orch.port);
    await waitAndCreateWorkspace(ctx);
    assert.deepEqual(writes(orch).map((write) => write.path),
      [...BACKEND_AGENTS, ...agentWrites(ctx).map((write) => write.path).filter((path) => path !== `${profilePath(PAS)}/portrait`), '/api/recurring-jobs']);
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
    const first = writes(orch).length;
    await waitAndCreateWorkspace(ctx);
    assert.equal(writes(orch).length - first, profilePaths(ctx).length + 1);
    assert.equal(orch.profiles.size, PROFILE_COUNT);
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
  assert.ok(text.includes(PAS.name.ja), 'the summary names the default PAS in the installation language');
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
  const names = LANGUAGES.map((lang) => readInstallerText(lang).nodeResourceAutomations);
  for (const table of names) {
    assert.deepEqual(Object.keys(table).sort(), [...NODE_RESOURCE_PRESETS].sort());
    for (const preset of NODE_RESOURCE_PRESETS) assert.ok(table[preset].trim());
  }
  assert.deepEqual(
    Object.fromEntries(LANGUAGES.map((lang) => [lang, readInstallerText(lang).nodeResourceAutomations['node-resource-low-load@1']])),
    {
      ko: '노드 저부하 재개 검토',
      en: 'Node low load resume review',
      ja: 'ノード低負荷の再開検討',
      'zh-Hans': '节点低负载恢复审查',
    },
  );
});
