import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const gate = fileURLToPath(new URL('./with-heavy-slot.mjs', import.meta.url));
const env = { ...process.env, CI: 'false', SOULSTREAM_HEAVY_SLOT_HELD: '' };
const run = (args, overrides = {}, entry = gate) => promisify(execFile)(process.execPath, [entry, ...args],
  { env: { ...env, ...overrides }, timeout: 15000 });

test('missing flock warns once and lets nested commands run', { skip: process.platform === 'win32' }, async () => {
  const result = await run([process.execPath, gate, process.execPath, '-p', '42'], { PATH: '/nonexistent' });
  assert.equal(result.stdout.trim(), '42');
  assert.match(result.stderr.trim(), /^.*flock unavailable.*$/);
});

test('four nested jobs share two slots and crashed children free both', { skip: spawnSync('flock', ['--version']).error?.code === 'ENOENT' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'heavy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, 'gate.mjs');
  writeFileSync(entry, `
    import { runHeavyCommand } from '${new URL('./with-heavy-slot.mjs', import.meta.url)}';
    await runHeavyCommand(process.argv.slice(2), import.meta.dirname);
  `);
  const isolated = args => run(args, {}, entry);
  const crash = () => isolated([process.execPath, '-e', 'process.kill(process.pid, "SIGKILL")']);
  await Promise.all([assert.rejects(crash(), { code: 1 }), assert.rejects(crash(), { code: 1 })]);
  const jobs = await Promise.all(Array.from({ length: 4 }, () =>
    isolated([process.execPath, entry, process.execPath, '-e', `
      if (process.env.SOULSTREAM_HEAVY_SLOT_HELD !== '1') process.exit(2);
      const start = Date.now();
      setTimeout(() => console.log(JSON.stringify([start, Date.now()])), 500);
    `])));
  const intervals = jobs.map(job => JSON.parse(job.stdout));
  const active = intervals.map(([time]) => intervals.filter(([a, b]) => a <= time && time < b).length);
  assert.equal(Math.max(...active), 2);
});

test('CI bypasses locking', async () => {
  const result = await run([process.execPath, '-p', 'process.env.SOULSTREAM_HEAVY_SLOT_HELD'], { CI: 'true' });
  assert.equal(result.stdout.trim(), '');
});
