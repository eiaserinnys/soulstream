// install/tools/seed-test-claude-token.mjs against a fixture snapshot.
//
// Nothing here reaches a server: --local-dir writes into a temporary folder and
// --ssh runs a fake ssh placed first on PATH.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../tools/seed-test-claude-token.mjs', import.meta.url));
const HOUR = 3_600_000;
const tokens = ['at-disabled-secret', 'at-relogin-secret', 'at-busy-secret', 'at-quiet-secret', 'rt-quiet-secret'];

const account = (id, utilization, extra = {}) => ({
  id,
  email: `${id}@example.com`,
  plan: 'max',
  enabled: true,
  priority: 3,
  auth_state: 'ok',
  relogin_reason: null,
  access_token: `at-${id}-secret`,
  expires_at: new Date(Date.now() + 5 * HOUR).toISOString(),
  usage_raw: { seven_day: { utilization } },
  usage_fetched_at: new Date().toISOString(),
  ...extra,
});

const accounts = () => [
  account('disabled', 1, { enabled: false }),
  account('relogin', 2, { auth_state: 'needs_relogin' }),
  account('busy', 80),
  account('quiet', 10, { refresh_token: 'rt-quiet-secret', refreshToken: 'rt-quiet-secret' }),
];

function sandbox(t, list = accounts()) {
  const dir = mkdtempSync(join(tmpdir(), 'seed-token-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const snapshot = join(dir, 'snapshot.json');
  writeFileSync(snapshot, JSON.stringify({ revision: 1, receive: true, accounts: list }));
  const target = join(dir, 'target');
  return { dir, snapshot, target };
}

const run = (args, env = process.env) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });

function listTree(root, at = root) {
  return readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
    const path = join(at, entry.name);
    return entry.isDirectory() ? [relative(root, path), ...listTree(root, path)] : [relative(root, path)];
  }).sort();
}

const mode = (path) => statSync(path).mode & 0o777;
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

function assertSeeded(target, id, source) {
  const credentials = `profiles/${id}/.credentials.json`;
  assert.deepEqual(listTree(target), ['accounts.json', 'profiles', `profiles/${id}`, credentials]);
  for (const folder of ['.', 'profiles', `profiles/${id}`]) assert.equal(mode(join(target, folder)), 0o700, folder);
  for (const file of ['accounts.json', credentials]) {
    assert.equal(mode(join(target, file)), 0o600, file);
    assert.doesNotMatch(readFileSync(join(target, file), 'utf8'), /refresh/i, file);
  }
  const store = json(join(target, 'accounts.json'));
  const { created_at: createdAt, ...record } = store.accounts[0];
  assert.equal(store.version, 1);
  assert.equal(store.accounts.length, 1);
  assert.deepEqual(record, { id, email: `${id}@example.com`, plan: 'max', enabled: true, priority: 0 });
  assert.ok(Number.isFinite(Date.parse(createdAt)));
  assert.deepEqual(json(join(target, credentials)), {
    claudeAiOauth: {
      accessToken: `at-${id}-secret`,
      expiresAt: Date.parse(source.find((item) => item.id === id).expires_at),
      scopes: [
        'user:file_upload', 'user:inference', 'user:mcp_servers', 'user:plugins', 'user:profile',
        'user:sessions:claude_code',
      ],
      subscriptionType: 'max',
    },
  });
}

const assertNoToken = (text) => {
  for (const token of tokens) assert.ok(!text.includes(token), 'a token value leaked');
};

test('--local-dir seeds only the least used healthy account, or the one named by --email', (t) => {
  const list = accounts();
  const auto = sandbox(t, list);
  const result = run(['--snapshot', auto.snapshot, '--local-dir', auto.target, '--owner', '']);
  assert.equal(result.status, 0, result.stderr);
  assertSeeded(auto.target, 'quiet', list);
  assert.match(result.stdout, /quiet@example\.com/);
  assertNoToken(result.stdout + result.stderr);

  const named = sandbox(t, list);
  const picked = run(['--snapshot', named.snapshot, '--local-dir', named.target, '--owner', '', '--email', 'busy@example.com']);
  assert.equal(picked.status, 0, picked.stderr);
  assertSeeded(named.target, 'busy', list);
});

test('a token that expires too soon stops the run before any file is written', (t) => {
  const { snapshot, target } = sandbox(t, [account('short', 5, { expires_at: Date.now() + HOUR })]);
  mkdirSync(target);
  const result = run(['--snapshot', snapshot, '--local-dir', target, '--owner', '']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /minutes/);
  assert.deepEqual(listTree(target), []);
});

test('--ssh sends the token only through the standard input of ssh', (t) => {
  const list = accounts();
  const { dir, snapshot, target } = sandbox(t, list);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$FAKE_SSH_DIR/argv"\ncat > "$FAKE_SSH_DIR/stdin"\n');
  chmodSync(join(bin, 'ssh'), 0o755);

  const result = run(
    ['--snapshot', snapshot, '--ssh', 'root@test-vm', '--ssh-arg', '-i', '--ssh-arg', 'key', '--owner', '', '--accounts-dir', target],
    { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_SSH_DIR: dir },
  );
  assert.equal(result.status, 0, result.stderr);
  const argv = readFileSync(join(dir, 'argv'), 'utf8');
  assert.equal(argv, '-i\nkey\nroot@test-vm\nbash\n-s\n');
  assertNoToken(argv + result.stdout + result.stderr);
  assert.equal(existsSync(target), false);

  const remote = spawnSync('bash', ['-s'], { input: readFileSync(join(dir, 'stdin')), encoding: 'utf8' });
  assert.equal(remote.status, 0, remote.stderr);
  assertNoToken(remote.stdout + remote.stderr);
  assertSeeded(target, 'quiet', list);
});
