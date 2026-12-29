import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';

const gate = fileURLToPath(new URL('./with-heavy-slot.mjs', import.meta.url));
const env = { ...process.env, CI: 'false', SOULSTREAM_HEAVY_SLOT_HELD: '' };
const run = (args, overrides = {}) => promisify(execFile)(process.execPath, [gate, ...args],
  { env: { ...env, ...overrides }, timeout: 15000 });

test('four nested jobs share two slots and crashed children free both', { skip: process.platform === 'win32' }, async () => {
  const crash = () => run([process.execPath, '-e', 'process.kill(process.pid, "SIGKILL")']);
  await Promise.all([assert.rejects(crash(), { code: 1 }), assert.rejects(crash(), { code: 1 })]);
  const jobs = await Promise.all(Array.from({ length: 4 }, () =>
    run([process.execPath, gate, process.execPath, '-e', `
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
