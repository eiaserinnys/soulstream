import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFakeCommands, runBash } from './support/fake_commands.mjs';
import { copyCommonFiles } from './support/common_files.mjs';
import { LEAD, seedNodes } from './support/default_agents.mjs';

const script = resolve('install/install.sh');
const NODES = seedNodes();

function setup(map = NODES) {
  const dir = mkdtempSync(join(tmpdir(), 'install-card-lead-'));
  const home = join(dir, 'home'), root = join(home, 'soulstream'), atomRoot = join(home, 'atom');
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(atomRoot, { recursive: true });
  copyCommonFiles(root);
  writeFileSync(join(root, 'config', '.atom-seed-map.json'), JSON.stringify(map));
  writeFileSync(join(root, '.atom-api-key'), 'test-atom-key_0123456789abcdef\n');
  const fake = createFakeCommands(dir);
  const render = async (backends) => {
    const result = await runBash(`set -Eeuo pipefail
source "$INSTALL_SH"
as_soul() { if [[ "$1" == git ]]; then printf abc; else "$@"; fi; }
exec 3>&2
parse_args --backends ${backends}
setup_secrets "$ROOT" "$ATOM_ROOT"
render_config "$HOME_DIR" "$ROOT"
printf 'WARNINGS<%s>' "$MANAGED_CONFIG_WARNINGS"
`, [], { env: fake.env({ INSTALL_SH: script, HOME_DIR: home, ROOT: root, ATOM_ROOT: atomRoot }) });
    fake.assertNoProtectedRequests();
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const lead = LEAD.workspace_dir.replace('@ROOT@', root);
  return { dir, home, root, lead, render, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a claude render prepares the card lead folder with its settings, eye subagent and common-files link', async () => {
  const t = setup();
  try {
    await t.render('claude,codex');
    const settings = JSON.parse(readFileSync(join(t.lead, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(settings.permissions.additionalDirectories, [`${t.home}/workspace`, `${t.root}/.local/agent-common`]);
    assert.equal(settings.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1');
    const eye = readFileSync(join(t.lead, '.claude', 'agents', 'eye.md'), 'utf8');
    assert.match(eye, /^name: eye$/m);
    assert.ok(eye.includes(`${t.home}/workspace`));
    assert.ok(!/@(HOME|ROOT)@/.test(eye));
    assert.equal(readlinkSync(join(t.lead, 'common-files')), `${t.root}/.local/agent-common`);
    const record = readFileSync(join(t.root, 'config', '.installer-managed.sha256'), 'utf8');
    for (const file of ['settings.json', 'agents/eye.md']) assert.ok(record.includes(join(t.lead, '.claude', file)), file);
  } finally { t.cleanup(); }
});

test('without the claude backend or a card lead seed root there is no card lead folder', async () => {
  const absent = [['codex', NODES], ...LEAD.requires_seed.map((name) => ['claude,codex', Object.fromEntries(Object.entries(NODES).filter(([key]) => key !== name))])];
  for (const [backends, map] of absent) {
    const t = setup(map);
    try {
      await t.render(backends);
      assert.ok(!existsSync(t.lead), backends);
    } finally { t.cleanup(); }
  }
});

test('an edited card lead settings.json is kept on a rerun and an unedited one is replaced', async () => {
  const t = setup();
  try {
    await t.render('claude');
    const settings = join(t.lead, '.claude', 'settings.json');
    const template = join(t.root, 'install', LEAD.workspace_template, '.claude', 'settings.json');
    writeFileSync(template, readFileSync(template, 'utf8').replace('"1"', '"0"'));
    await t.render('claude');
    assert.equal(JSON.parse(readFileSync(settings, 'utf8')).env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '0');
    assert.ok(!existsSync(`${settings}.installer-new`));

    writeFileSync(settings, '{"env":{"MY_SETTING":"1"}}\n');
    const result = await t.render('claude');
    assert.equal(readFileSync(settings, 'utf8'), '{"env":{"MY_SETTING":"1"}}\n');
    assert.equal(JSON.parse(readFileSync(`${settings}.installer-new`, 'utf8')).env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '0');
    assert.ok(result.stdout.includes(`Kept your ${settings}; the installer's version is in ${settings}.installer-new.`), result.stdout);
  } finally { t.cleanup(); }
});
