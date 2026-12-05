// Integrity checks for the public atom seed.
//
// The seed is published byte-for-byte as reviewed; the sha256 comparison in
// the unit's verify step owns the byte-identity check.
// This file checks the seed's internal contract:
// shape, ordering, placeholders, link blocks, forbidden patterns and profile
// arguments.
//
// Link block rules are transcribed from the load_skill parser:
//   orch-server-ts/src/mcp/skill_handlers.ts (load_skill)
//   orch-server-ts/src/skills/link_blocks.ts:56-152 (fence scan + field rules)
// The TypeScript parser cannot be imported from a plain node:test file, so the
// fence grammar and field rules are re-implemented below.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildCreatePayload, placeholderKeys, validateSeed } from '../seed/load_atom_seed.mjs';

import { readInstallerText } from '../seed/locales/installer-text.mjs';
import { completeLanguages } from '../seed/locales/languages.mjs';
import { readLocalizedSeed } from '../seed/locales/seed.mjs';
import { forbiddenSeedText } from '../seed/locales/text.mjs';
import { compareLinkBlocks, extractLinkBlocks, parseLinkBlockBody } from './support/seed_link_blocks.mjs';

const SEED_PATH = fileURLToPath(new URL('../seed/atom-seed.json', import.meta.url));
const SEED = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
const CARDS = SEED.entries.filter((entry) => entry.entry_kind === 'card');
const UUID_RE = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;

function seedTexts(seed) {
  const rows = [];
  for (const entry of seed.entries) {
    rows.push([`title:${entry.key}`, entry.title ?? '']);
    rows.push([`content:${entry.key}`, entry.content ?? '']);
  }
  for (const [name, key] of Object.entries(seed.exported_keys)) {
    rows.push([`exported:${name}`, String(key)]);
  }
  return rows;
}

test('every model preset id named by the seed is in the model catalog, in every language', () => {
  const catalog = fs.readFileSync(new URL('../../packages/model-catalog/data/model-catalog.yaml', import.meta.url), 'utf8');
  const block = catalog.split(/^presets:$/m)[1].split(/^\S/m)[0];
  const presets = new Set([...block.matchAll(/^  - id: (\S+)$/gm)].map((match) => match[1]));
  assert.ok(presets.size > 0, 'no presets read from the model catalog');
  // A token is preset-shaped when its family is a catalog family and its next segment is a version or one the
  // catalog uses, so agent ids such as claude-default and codex-default are not read as presets.
  const families = new Map();
  for (const id of presets) {
    const [family, line] = id.split('-');
    families.set(family, (families.get(family) ?? new Set()).add(line));
  }
  const token = /(?<![\w.-])[a-z]+(?:-[a-z0-9]+(?:\.[a-z0-9]+)*)+/g;
  const unknown = [];
  for (const lang of completeLanguages) {
    for (const [at, text] of seedTexts(readLocalizedSeed(SEED_PATH, lang).seed)) {
      for (const [id] of text.matchAll(token)) {
        const [family, line] = id.split('-');
        const shaped = families.has(family) && (/^\d/.test(line) || families.get(family).has(line));
        if (shaped && !presets.has(id)) unknown.push(`${lang} ${at}: ${id}`);
      }
    }
  }
  assert.deepEqual(unknown, []);
});

test('seed shape: schema and roots', () => {
  assert.equal(SEED.schema_version, 1);
  const roots = SEED.entries.filter((entry) => (entry.parent ?? null) === null).map((entry) => entry.title);
  assert.deepEqual(roots, ['에이전트', '프로젝트', '실수 사례']);
});

test('the seed exports the installer seed names', () => {
  const installerPath = new URL('../install.sh', import.meta.url);
  const installer = fs.readFileSync(installerPath, 'utf8');
  const [, names] = /^ATOM_SEED_NAMES='([^']+)'$/m.exec(installer);
  for (const name of names.split(/\s+/)) {
    assert.ok(Object.hasOwn(SEED.exported_keys, name), `missing seed export: ${name}`);
  }
});

test('the agent root carries only the shared bundles and the seed validates', () => {
  const bundles = SEED.entries.filter((entry) => entry.parent === 'agent.root').map((entry) => entry.key);
  assert.deepEqual(bundles, ['common.root', 'claude_common.root', 'coding_common.root']);
  assert.doesNotThrow(() => validateSeed(SEED));
});

test('validateSeed accepts a symlink to a card and rejects broken symlink references', () => {
  const virtual = () => ({
    exported_keys: {},
    entries: [
      { key: 'agent-a', title: 'agent-a', parent: null, entry_kind: 'card', content: '' },
      { key: 'agent-a.link', title: 'agent-a', parent: 'agent-a', entry_kind: 'symlink', symlink_target: 'agent-a' },
    ],
  });
  assert.doesNotThrow(() => validateSeed(virtual()));
  const missingTarget = virtual();
  missingTarget.entries[1].symlink_target = 'agent-b';
  assert.throws(() => validateSeed(missingTarget), /targets a non-card key/);
  const symlinkPlaceholder = virtual();
  symlinkPlaceholder.entries[0].content = '{{node_id:agent-a.link}}';
  assert.throws(() => validateSeed(symlinkPlaceholder), /non-card key/);
});

test('validateSeed accepts the approved seed and rejects contract violations', () => {
  assert.doesNotThrow(() => validateSeed(SEED));
  const clone = () => structuredClone(SEED);
  const duplicate = clone();
  duplicate.entries.push(structuredClone(CARDS[0]));
  assert.throws(() => validateSeed(duplicate), /duplicate seed key/);

  const badKind = clone();
  badKind.entries.find((entry) => entry.entry_kind === 'card').entry_kind = 'folder';
  assert.throws(() => validateSeed(badKind), /invalid entry_kind/);

  const laterParent = clone();
  laterParent.entries.push({ key: 'zz.late.child', title: 'late', card_type: 'knowledge', parent: 'zz.not.yet', entry_kind: 'card', content: '' });
  assert.throws(() => validateSeed(laterParent), /not a preceding card/);

  const badExport = clone();
  badExport.exported_keys = { ...badExport.exported_keys, broken: 'no.such.key' };
  assert.throws(() => validateSeed(badExport), /does not exist/);
});

test('buildCreatePayload: one create per card, seed order, positions, body under the Fastify limit', () => {
  const installId = '00000000-0000-4000-8000-000000000000';
  const payload = buildCreatePayload(SEED, installId);
  assert.equal(payload.creates.length, CARDS.length);
  assert.deepEqual(payload.creates.map((item) => item.temp_id), CARDS.map((entry) => entry.key));
  const size = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(size < 1_048_576, `batch body is ${size} bytes`);

  const counters = new Map();
  for (const entry of SEED.entries) {
    const parent = entry.parent ?? null;
    const index = counters.get(parent) ?? 0;
    counters.set(parent, index + 1);
    if (entry.entry_kind !== 'card') continue;
    const item = payload.creates.find((create) => create.temp_id === entry.key);
    assert.equal(item.position, 100 * (index + 1), `position mismatch for ${entry.key}`);
    if (parent === null) assert.equal('parent_temp_id' in item, false, `root create ${entry.key} must omit parent_temp_id`);
    else assert.equal(item.parent_temp_id, parent);
    assert.equal(item.source_type, 'soulstream-seed');
    assert.equal(item.source_ref, `${installId}:${entry.key}`);
  }
});

// --- link blocks -----------------------------------------------------------

test('ja link block fixture resolves a translated include section outside example fences', () => {
  const entry = { key: 'skill.fixture', title: 'fixture', content: "body_node_id: '{{node_id:skill.fixture.body}}'" };
  const body = { key: 'skill.fixture.body', title: 'body', content: '## 원문' };
  const caller = { key: 'caller', content: '```link\ninclude: fixture\nsection: 원문\n```' };
  const original = [entry, body, caller];
  const translatedCaller = {
    ...caller,
    content: '~~~~markdown\n```link\ninclude: example\n```\n~~~~\n' + caller.content.replace('원문', '見出し'),
  };
  const compare = (content) => compareLinkBlocks('ja', original, [entry, { ...body, content }, translatedCaller]);
  assert.throws(() => compare('```markdown\n## 見出し\n```'), /ja caller link block #1 section "見出し" must match one heading in skill\.fixture\.body/);
  compare('### `見出し` <!-- comment -->');
});

// --- forbidden patterns ----------------------------------------------------

// Every string in the seed, wherever it sits: object keys and values at any depth (entry key, title,
// content, tags, parent, symlink target, exported keys and the rest). Locations name the entry key and
// the field path only.
function seedStringFields(seed) {
  const rows = [];
  const walk = (value, where) => {
    if (typeof value === 'string') rows.push([where, value]);
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${where}[${index}]`));
    else if (value !== null && typeof value === 'object') {
      for (const [name, item] of Object.entries(value)) {
        rows.push([`${where} (field name)`, name]);
        walk(item, `${where}.${name}`);
      }
    }
  };
  for (const [name, value] of Object.entries(seed)) {
    if (name === 'entries') continue;
    walk(value, `seed.${name}`);
  }
  for (const entry of seed.entries) walk(entry, `entry:${entry.key}`);
  return rows;
}

// --- install profile arguments ---------------------------------------------

test('agent_id / profile / mcp_profile arguments match the install profile set', () => {
  const agentIds = new Set(['claude-default', 'codex-default', 'antigravity-default']);
  const allowed = {
    agent_id: agentIds,
    agentId: agentIds,
    profile: new Set(['default', 'pas']),
    mcp_profile: new Set(['default', 'pas']),
  };
  const placeholder = '실행할-에이전트-ID';
  const assignmentRe = /(?:^|[^\w-])["']?(agent_id|agentId|mcp_profile|profile)["']?\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^\s,;)}\]]+))/g;
  let seen = 0;
  for (const entry of CARDS) {
    for (const match of (entry.content ?? '').matchAll(assignmentRe)) {
      const name = match[1];
      const value = match[2] ?? match[3] ?? match[4];
      seen += 1;
      if (name === 'agent_id' || name === 'agentId') {
        assert.ok(allowed[name].has(value) || value === placeholder, `unknown agent id in ${entry.key}: ${value}`);
      } else {
        assert.ok(allowed[name].has(value), `unknown ${name} in ${entry.key}: ${value}`);
      }
    }
  }
  assert.ok(seen >= 4, `expected the seed profile arguments, found ${seen}`);
});

test('card-work links documents by relative url', () => {
  const cardWork = SEED.entries.find((entry) => entry.key === 'skill.card_work.body')?.content ?? '';
  assert.ok(cardWork.includes('/?document='), 'card-work must show the relative document link form');
  assert.ok(cardWork.includes('document.id'), 'card-work must name the document id to use');
});

// --- self-growing install: new skills, catalog and guidance --------------------

const entryByKey = (key) => SEED.entries.find((entry) => entry.key === key);
const contentOf = (key) => entryByKey(key)?.content ?? '';
const NEW_SKILLS = {
  'skill.daily_review': 'daily-review',
  'skill.skill_creator': 'skill-creator',
  'skill.git_setup': 'git-setup',
  'skill.html_make': 'html-make',
};
const HTML_PRESET = 'catalog.html_design_preset';
const SHARD_KEYS = ['index_preset', 'apple_preset', 'astryx_preset'].map((name) => `${HTML_PRESET}.shard.${name}`);
const NEWLY_WRITTEN_KEYS = [
  ...Object.keys(NEW_SKILLS).flatMap((key) => [key, `${key}.body`]),
  HTML_PRESET,
  `${HTML_PRESET}.body`,
  ...SHARD_KEYS,
  'projects.root',
  'common.soulstream_guide.settings',
];

test('new skills: structure card names the body card, body cards exist, skill-creator stays under 4,000 chars', () => {
  for (const [key, name] of Object.entries(NEW_SKILLS)) {
    const structure = entryByKey(key);
    assert.equal(structure.title, name);
    assert.equal(structure.parent, 'common.skills');
    assert.ok(structure.content.includes(`body_node_id: '{{node_id:${key}.body}}'`), `${key} must point at its body card`);
    assert.equal(entryByKey(`${key}.body`)?.parent, key, `${key}.body must sit under the skill`);
    assert.ok(contentOf(`${key}.body`).length > 500, `${key} body is too short`);
  }
  assert.ok(contentOf('skill.skill_creator.body').length <= 4000);
});

test('html-design-preset catalog: three shards of 2,000 to 3,500 chars and an html-make that includes it', () => {
  const structure = contentOf(HTML_PRESET);
  assert.match(structure, /composition: bundle/);
  assert.equal(entryByKey(HTML_PRESET).parent, 'common.catalogs');
  assert.equal(entryByKey(`${HTML_PRESET}.body`).parent, HTML_PRESET);
  for (const key of SHARD_KEYS) {
    assert.ok(structure.includes(`node_id: {{node_id:${key}}}`), `catalog must list shard ${key}`);
    assert.equal(entryByKey(key).parent, `${HTML_PRESET}.body`);
    const size = [...contentOf(key)].length;
    assert.ok(size >= 2000 && size <= 3500, `${key} has ${size} chars`);
  }
  const htmlMake = contentOf('skill.html_make.body');
  assert.ok(htmlMake.includes('include: html-design-preset'));
  assert.ok(htmlMake.includes('node "$AGENT_COMMON_FILES_DIR/skills/html-make/scripts/check-ui-css.mjs"'));
  assert.ok(htmlMake.includes('register_attachment'));
  assert.ok(htmlMake.includes('.local/artifacts/'));
  assert.ok(htmlMake.includes('파일 저장소'));
});

test('new skill bodies only link to skills and catalogs that the seed carries', () => {
  const skillNames = new Set(SEED.entries.filter((entry) => entry.parent === 'common.skills').map((entry) => entry.title));
  const catalogNames = new Set(SEED.entries.filter((entry) => entry.parent === 'common.catalogs').map((entry) => entry.title));
  for (const key of Object.keys(NEW_SKILLS)) {
    for (const body of extractLinkBlocks(contentOf(`${key}.body`))) {
      const { kind, fields } = parseLinkBlockBody(body);
      if (kind === 'call') assert.ok(skillNames.has(fields.call), `${key} calls an unknown skill: ${fields.call}`);
      if (kind === 'include') assert.ok(skillNames.has(fields.include) || catalogNames.has(fields.include), `${key} includes an unknown document: ${fields.include}`);
    }
  }
});

test('guidance cards carry the repository and project-memory rules', () => {
  const projects = contentOf('projects.root');
  for (const text of ['개요와 경로', '아키텍처와 결정', '개발 주의사항', '4,000자', '1,500자', '`initial_context`', '`atomReferences`', '`batch_page_operations`', '`expected_version`']) {
    assert.ok(projects.includes(text), `projects.root is missing: ${text}`);
  }
  assert.ok(contentOf('skill.card_work.body').includes('프로젝트 지식 게이트'));
  assert.ok(contentOf('skill.card_work.body').includes('저장소 미설정 오류'));
  assert.ok(contentOf('skill.worktree_manager.body').includes('`git-setup`'));
  assert.ok(contentOf('common.rules.skill_dispatch').includes('스크립트와 자산은 `$AGENT_COMMON_FILES_DIR/skills/<스킬명>/`에서 읽는다.'));
  const settings = contentOf('common.soulstream_guide.settings');
  for (const heading of ['## 개인 환경', '## 세션과 작업', '## 에이전트와 노드', '## 기록과 관리']) assert.ok(settings.includes(heading), `settings is missing ${heading}`);
  for (const tab of ['Git과 저장소', '스킬과 카탈로그', '코딩 에이전트 연결', '파일 저장소']) assert.ok(settings.includes(tab), `settings is missing ${tab}`);
  assert.ok(contentOf('common.soulstream_guide.config_files').includes('`AGENT_COMMON_FILES_DIR`'));
});

test('newly written seed text avoids the long hyphen, the middle dot and the em dash', () => {
  for (const key of NEWLY_WRITTEN_KEYS) {
    assert.equal(/[―·—]/.test(contentOf(key)), false, `forbidden dash or middle dot in ${key}`);
  }
});

test('seed guidance names the settings tabs the way the dashboard does', () => {
  const unified = SEED.entries.filter((entry) => /작업과 실행/.test(`${entry.title ?? ''}\n${entry.content ?? ''}`)).map((entry) => entry.key);
  assert.deepEqual(unified, [], 'the dashboard has no 작업과 실행 group');
  const codingLogin = contentOf('common.soulstream_guide.coding_login');
  assert.ok(codingLogin.includes('코딩 에이전트 연결') && codingLogin.includes('에이전트와 노드'));
  assert.ok(contentOf('common.soulstream_guide.first_window').includes('코딩 에이전트 연결'));
  const staleTab = /설정 → 코딩 에이전트(?! 연결)|설정 → 에이전트(?!와 노드| 프로필)/;
  const stale = SEED.entries.filter((entry) => staleTab.test(entry.content ?? '')).map((entry) => entry.key);
  assert.deepEqual(stale, [], 'settings tabs must use the dashboard labels');
});

const adminMark = { ko: '(관리자)', en: ' (Admin)', ja: '（管理者）', 'zh-Hans': '（管理员）' };
const buttonQuotes = { ko: ['「', '」'], en: ['“', '”'], ja: ['「', '」'], 'zh-Hans': ['“', '”'] };

for (const lang of completeLanguages) {
  const { seed } = readLocalizedSeed(SEED_PATH, lang);
  const cards = seed.entries.filter((entry) => entry.entry_kind === 'card');
  const file = new URL(`../../packages/i18n/src/locales/${lang}/settings.json`, import.meta.url);
  const dictionary = JSON.parse(fs.readFileSync(file, 'utf8'));

  test(`${lang} titles are non-empty and at most 50 code points`, () => {
    for (const entry of seed.entries) {
      assert.equal(typeof entry.title, 'string');
      assert.ok(entry.title.length > 0, `empty title for ${entry.key}`);
      assert.ok([...entry.title].length <= 50, `title over 50 code points: ${entry.key}`);
    }
  });

  test(`${lang} placeholders point at card keys, no card_id form`, () => {
    const replacements = cards.filter((entry) => placeholderKeys(entry.content ?? '').length > 0);
    const symlinks = seed.entries.filter((entry) => entry.entry_kind === 'symlink');
    const cardKeys = new Set(cards.map((entry) => entry.key));
    for (const entry of replacements) {
      for (const key of placeholderKeys(entry.content ?? '')) {
        assert.ok(cardKeys.has(key), `placeholder points at a non-card key: ${key}`);
      }
    }
    for (const [, text] of seedTexts(seed)) {
      assert.equal(text.includes('{{card_id:'), false, 'seed must not use the {{card_id: placeholder form');
    }
    assert.equal(symlinks.some((entry) => entry.content !== undefined), false, 'symlink entries must not carry content');
  });

  test(`${lang} link blocks follow the load_skill rules and contain only placeholder node references`, () => {
    let blockCount = 0;
    for (const entry of cards) {
      for (const body of extractLinkBlocks(entry.content ?? '')) {
        blockCount += 1;
        assert.doesNotThrow(() => parseLinkBlockBody(body), `invalid link block in ${entry.key}`);
        assert.equal(UUID_RE.test(body), false, `raw node id inside a link block of ${entry.key}`);
        UUID_RE.lastIndex = 0;
        for (const line of body.split('\n')) {
          const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line);
          if (!match) continue;
          if (!/node_?id/i.test(match[1])) continue;
          assert.match(match[2].trim(), /^\{\{node_id:[^}]+\}\}$/, `node reference must be a placeholder in ${entry.key}`);
        }
      }
    }
    assert.ok(blockCount > 0, 'the seed is expected to contain link blocks');
  });

  if (lang !== 'ko') {
    test(`${lang} link blocks match the Korean seed and resolve include sections`, () => {
      compareLinkBlocks(lang, CARDS, cards);
    });
  }

  test(`${lang} forbidden patterns: seed titles, content and exports contain only public text`, () => {
    for (const [where, text] of seedTexts(seed)) {
      const violation = forbiddenSeedText(text);
      assert.equal(violation, undefined, `${where}: ${violation}`);
    }
  });

  test(`${lang} all seed strings follow the public seed text rules`, () => {
    for (const [where, text] of seedStringFields(seed)) {
      const violation = forbiddenSeedText(text);
      assert.equal(violation, undefined, `${where}: ${violation}`);
    }
  });

  test(`${lang} installer text uses the dashboard coding agent login path`, () => {
    const expected = `${dictionary.title} → ${dictionary.tabs.coding_agents.label}`;
    assert.equal(readInstallerText(lang).codingAgentsPath, expected);
  });

  test(`${lang} card question guidance names the ask-back button the way the dashboard does`, () => {
    const cardsFile = new URL(`../../packages/i18n/src/locales/${lang}/cards.json`, import.meta.url);
    const [open, close] = buttonQuotes[lang];
    const button = `${open}${JSON.parse(fs.readFileSync(cardsFile, 'utf8')).askBack}${close}`;
    const { content } = seed.entries.find((entry) => entry.key === 'skill.card_work.body');
    assert.ok(content.includes(button), `skill.card_work.body does not name the ask-back button ${button}`);
    assert.ok(!content.includes('質問を返す'), 'skill.card_work.body still uses an old ask-back button name');
  });

  test(`${lang} settings card lists every dashboard group and tab with the same admin marks`, () => {
    const source = fs.readFileSync(new URL('../../unified-dashboard/client/components/config/configTabs.ts', import.meta.url), 'utf8');
    const tabs = [...source.matchAll(/\{ id: "(\w+)", label: "([^"]+)",[^\n]*?group: "(\w+)", adminOnly: (true|false)/g)]
      .map(([, id, , group, admin]) => ({ label: dictionary.tabs[id].label, group, adminOnly: admin === 'true' }));
    const groups = [...source.matchAll(/\{ id: "(\w+)", label: "([^"]+)" \}/g)].map(([, id]) => dictionary.groups[id]);
    assert.equal(tabs.length, 22, 'expected 22 CONFIG_TABS labels');
    assert.equal(groups.length, 4, 'expected 4 CONFIG_TAB_GROUPS labels');
    const settings = seed.entries.find((entry) => entry.key === 'common.soulstream_guide.settings').content;
    for (const group of groups) assert.ok(settings.includes(`## ${group}\n`), `settings is missing the group heading ${group}`);
    for (const tab of tabs) {
      const marked = `- ${tab.label}${adminMark[lang]}:`;
      const line = settings.split('\n').find((text) => text.startsWith(`- ${tab.label}:`) || text.startsWith(marked));
      assert.ok(line, `settings is missing a line for the tab ${tab.label}`);
      assert.equal(line.startsWith(marked), tab.adminOnly, `admin mark of ${tab.label} differs from configTabs.ts`);
    }
    if (lang === 'ko') {
      const guide = contentOf('skill.soulstream_guide.body');
      assert.ok(!guide.includes('세 묶음') && guide.includes('네 묶음'), 'the guide skill must say four groups');
    }
  });
}
