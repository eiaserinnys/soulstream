import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { copyCommonFiles } from './support/common_files.mjs';

const INSTALLER = resolve('install/install.sh');
const CANONICAL = resolve('scripts/check-ui-css.mjs');

function install(root) {
  const run = spawnSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; mkdir -p "$2/.local/agent-common"; sync_common_files "$2"', 'bash', INSTALLER, root], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
}

function installedRoot() {
  const root = mkdtempSync(join(tmpdir(), 'common-files-install-'));
  copyCommonFiles(root);
  install(root);
  const scripts = join(root, '.local/agent-common/skills/html-make/scripts');
  return { root, scripts, checker: join(scripts, 'check-ui-css.mjs') };
}

function workFolder(style) {
  const dir = mkdtempSync(join(tmpdir(), 'common-files-'));
  writeFileSync(join(dir, 'tokens.css'), ':root { --ink: #101010; --gap: 8px; }\n');
  writeFileSync(join(dir, 'style.css'), style);
  writeFileSync(join(dir, 'ui-css-baseline.json'), '{}\n');
  return dir;
}

test('the installed CSS checker is the repository script, byte for byte', () => {
  const t = installedRoot();
  try {
    assert.ok(readFileSync(t.checker).equals(readFileSync(CANONICAL)));
    const source = readFileSync(t.checker, 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
    assert.ok(imports.length > 0 && imports.every((name) => name.startsWith('node:')), `non-builtin import: ${imports}`);
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});

test('the installed CSS checker passes tokenized CSS and reports literals outside tokens.css', () => {
  const t = installedRoot();
  const clean = workFolder('body { color: var(--ink); margin: var(--gap); }\n');
  const dirty = workFolder('body { color: #202020; margin: 8px; }\n');
  const check = (dir) => spawnSync('node', [t.checker, '--root', dir, '--config', join(t.scripts, 'ui-css-check.config.json')], { encoding: 'utf8' });
  try {
    const passed = check(clean);
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.equal(passed.stdout, [
      'color-literal: 0', 'font-literal: 0', 'radius-literal: 0', 'spacing-literal: 0', 'selection-outside-policy: 0', 'outline-none: 0',
      'tw-text-arbitrary: 비활성', 'tw-rounded-arbitrary: 비활성', '',
    ].join('\n'));
    const failed = check(dirty);
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout, /color-literal style\.css: 기준치 0, 지금 1\nstyle\.css:1: color: #202020;\n/);
    assert.match(failed.stdout, /spacing-literal style\.css: 기준치 0, 지금 1\nstyle\.css:1: margin: 8px;\n/);
  } finally { for (const dir of [t.root, clean, dirty]) rmSync(dir, { recursive: true, force: true }); }
});

test('a rerun replaces the installed CSS checker with the checkout script and keeps files the user added', () => {
  const t = installedRoot();
  try {
    const custom = join(t.root, '.local/agent-common/skills/my-custom/run.mjs');
    const neighbour = join(t.scripts, 'my-note.txt');
    mkdirSync(join(custom, '..'), { recursive: true });
    writeFileSync(custom, 'console.log("mine");\n');
    writeFileSync(neighbour, 'mine\n');
    writeFileSync(t.checker, '// edited\n');
    const updated = Buffer.concat([readFileSync(CANONICAL), Buffer.from('// next revision\n')]);
    writeFileSync(join(t.root, 'scripts/check-ui-css.mjs'), updated);
    install(t.root);
    assert.ok(readFileSync(t.checker).equals(updated), 'the installed checker follows the checkout script');
    assert.equal(readFileSync(custom, 'utf8'), 'console.log("mine");\n');
    assert.equal(readFileSync(neighbour, 'utf8'), 'mine\n');
  } finally { rmSync(t.root, { recursive: true, force: true }); }
});
