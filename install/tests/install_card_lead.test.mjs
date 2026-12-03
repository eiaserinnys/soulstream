import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFakeCommands, runBash } from './support/fake_commands.mjs';
import { copyCatalog, copyCommonFiles } from './support/catalog.mjs';

const script = resolve('install/install.sh');
const NAMES = ['common_rules', 'common_rules_extra', 'codex_rules', 'claude_common_rules', 'coding_common_rules', 'coding_common_rules_extra',
  'seosoyoung_rules', 'seosoyoung_skills', 'card_orchestrator_root', 'delegation_shared_rules', 'card_lead_root', 'researcher_root', 'builder_root', 'delivery_root'];
const U = Object.fromEntries(NAMES.map((name, i) => [name, `0000000${i % 10}-cccc-4ddd-8eee-${String(i + 1).padStart(12, '0')}`]));
const PROFILE_ROOTS = { 'card-lead': 'card_lead_root', researcher: 'researcher_root', builder: 'builder_root', delivery: 'delivery_root' };
const SUBAGENT_DENIALS = ['Agent(general-purpose)', 'Agent(Explore)', 'Agent(Plan)', 'Agent(claude)', 'Agent(statusline-setup)'];
const SEAL_RULE = 'Bash(python3 common-files/skills/seal/scripts/seal.py spec:*)';

function setup(map = U) {
  const dir = mkdtempSync(join(tmpdir(), 'install-card-lead-'));
  const home = join(dir, 'home'), root = join(home, 'soulstream'), atomRoot = join(home, 'atom');
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(atomRoot, { recursive: true });
  copyCatalog(root);
  copyCommonFiles(root);
  cpSync(resolve('install/agent-workspaces'), join(root, 'install/agent-workspaces'), { recursive: true });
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
  const lead = join(root, '.local', 'agent-workspaces', 'card-lead');
  // Entries of agents.yaml by id, each the text from its "- id:" line to the next.
  const entries = () => Object.fromEntries(readFileSync(join(root, 'config', 'agents.yaml'), 'utf8').split(/^(?= {2}- id: )/m).slice(1)
    .map((text) => [text.match(/^ {2}- id: (.+)$/m)[1], text]));
  return { dir, home, root, lead, render, entries, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const listed = (text, key) => {
  const block = text.match(new RegExp(`^ {4}${key}:\\n((?: {6}- .*\\n)*)`, 'm'));
  return block ? block[1].split('\n').filter(Boolean).map((line) => line.replace(/^ {6}- /, '')) : [];
};

test('a claude render adds the card lead and all delegation helpers with localized names', async () => {
  const t = setup();
  try {
    await t.render('claude,codex');
    const entries = t.entries();
    const { profiles } = JSON.parse(readFileSync(resolve('install/seed/locales/ko/installer.json'), 'utf8'));
    for (const id of Object.keys(PROFILE_ROOTS)) assert.ok(entries[id], id);
    for (const id of Object.keys(PROFILE_ROOTS)) {
      assert.equal(entries[id].match(/^ {4}name: (.+)$/m)?.[1], profiles[id], id);
      const portrait = `install/assets/portraits/${id}.png`;
      assert.equal(entries[id].match(/^ {4}portrait_path: (.+)$/m)?.[1], join(t.root, portrait), id);
      assert.ok(existsSync(resolve(portrait)), portrait);
    }
    const lead = entries['card-lead'];
    assert.match(lead, /^ {4}backend: claude$/m);
    assert.match(lead, /^ {4}claude_permission_mode: dontAsk$/m);
    assert.match(lead, new RegExp(`^ {4}workspace_dir: ${t.root}/\\.local/agent-workspaces/card-lead$`, 'm'));
    const allowed = listed(lead, 'allowed_tools');
    assert.equal(allowed.filter((tool) => tool.startsWith('Bash(')).length, 1);
    assert.ok(allowed.includes(SEAL_RULE));
    assert.ok(allowed.includes(`Write(/${t.home}/workspace/.local/tmp/**)`));
    for (const tool of ['batch_search', 'quick_outline', 'read_slices']) {
      assert.ok(allowed.includes(`mcp__readkit__${tool}`), tool);
    }
    assert.ok(allowed.includes('mcp__soulstream__create_markdown_document'));
    assert.ok(allowed.includes('mcp__soulstream__run_tool_sequence'));
    const disallowed = listed(lead, 'disallowed_tools');
    for (const denial of SUBAGENT_DENIALS) assert.ok(disallowed.includes(denial), denial);
    assert.ok(lead.includes(`node_id: ${U.card_lead_root}`));
    assert.ok(entries.builder.includes(`node_id: ${U.builder_root}`));
    assert.ok(entries.researcher.includes(`node_id: ${U.researcher_root}`));
    assert.ok(entries.delivery.includes(`node_id: ${U.delivery_root}`));
    for (const id of ['builder', 'researcher', 'delivery']) assert.ok(entries[id].includes(`node_id: ${U.claude_common_rules}`), id);
    const settings = JSON.parse(readFileSync(join(t.lead, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(settings.permissions.additionalDirectories, [`${t.home}/workspace`, `${t.root}/.local/agent-common`]);
    assert.equal(settings.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1');
    assert.match(readFileSync(join(t.lead, '.claude', 'agents', 'eye.md'), 'utf8'), /^name: eye$/m);
    assert.equal(readlinkSync(join(t.lead, 'common-files')), `${t.root}/.local/agent-common`);
  } finally { t.cleanup(); }
});

test('a codex-only render has no card lead but has all delegation helpers', async () => {
  const t = setup();
  try {
    await t.render('codex');
    const ids = Object.keys(t.entries());
    assert.ok(!ids.includes('card-lead'));
    for (const id of ['researcher', 'builder', 'delivery']) assert.ok(ids.includes(id), ids.join(','));
    assert.ok(!existsSync(t.lead));
  } finally { t.cleanup(); }
});

test('a profile whose own seed root is missing is not rendered', async () => {
  for (const [absent, missing] of Object.entries(PROFILE_ROOTS)) {
    const t = setup(Object.fromEntries(Object.entries(U).filter(([name]) => name !== missing)));
    try {
      await t.render('claude,codex');
      const ids = Object.keys(t.entries());
      assert.ok(!ids.includes(absent), `${missing}: ${ids.join(',')}`);
      for (const id of Object.keys(PROFILE_ROOTS).filter((id) => id !== absent)) assert.ok(ids.includes(id), `${missing}: ${id}`);
      assert.equal(existsSync(t.lead), absent !== 'card-lead', missing);
    } finally { t.cleanup(); }
  }
});

test('an edited card lead settings.json is kept on a rerun and an unedited one is replaced', async () => {
  const t = setup();
  try {
    await t.render('claude');
    const settings = join(t.lead, '.claude', 'settings.json');
    const template = join(t.root, 'install', 'agent-workspaces', 'card-lead', '.claude', 'settings.json');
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
