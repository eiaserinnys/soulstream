import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeLanguages } from '../seed/locales/languages.mjs';
import { defaultSeedPath, readLocalizedSeed } from '../seed/locales/seed.mjs';
import { codeToken, maskSeedFences, maskSeedProse } from './support/seed_prose.mjs';

const named = /(?:`[\w.-]+`|(?<![\w./`-])[a-z][\w.-]+)/.source;
const cjkTarget = {
  ko: String.raw`(?: *의 *(?:스킬(?:의)? *)?| *)`,
  ja: String.raw`(?: *の *(?:スキル(?:の)? *)?| *)`,
  'zh-Hans': String.raw` *(?:技能 *)?(?:中?的?|中的) *`,
};
const cjkTitle = {
  ko: /「([^」\n]+)」(?: (카드|문서|스킬))?의 /g,
  ja: /「([^」\n]+)」(カード|文書|スキル)?の/g,
  'zh-Hans': /[「“]([^」”\n]+)[」”](卡片|文档|技能)?的/g,
};
const sectionMarker = String.raw`(?:§[ \t]*["“「]([^"”」\n]+)["”」])`;
const ruleQualifier = {
  ko: String.raw`(?:규칙[ \t]+)?`,
  en: String.raw`(?:rules?[ \t]+)?`,
  ja: String.raw`(?:規則[ \t]*)?`,
  'zh-Hans': String.raw`(?:规则[ \t]*)?`,
};

const unresolvedTargets = {
  'skill.card_work.body': {
    'soulstream-dev': 'The Soulstream development skill is outside this seed.',
    atom: 'The project name denotes an Atom tree item.',
  },
  'skill.statechart.body': {
    'diagram-autolayout': 'The diagram layout skill is outside this seed.',
  },
  'skill.skill_link_blocks.body': {
    rules: 'The agent-specific rule name is an example of a link include.',
  },
  'catalog.ui_practice.shard.scroll_overflow': {
    macOS: 'The quoted title is a system setting.',
    'app-specific': 'The quoted text describes a button label.',
  },
  'skill.general_create_rule': {
    atom: 'The quoted path denotes Atom tree items.',
  },
  'skill.mistake_record': {
    atom: 'The quoted name denotes an Atom tree item.',
  },
  'skill.mistake_record.body': {
    atom: 'The quoted name denotes an Atom tree item.',
  },
  'skill.daily_review.body': {
    atom: 'The project name denotes an Atom tree item.',
  },
  'seosoyoung.rules_pas.pas_role': {
    options: 'The quoted text is a choice label.',
  },
  'seosoyoung.rules_pas.persistent_report': {
    title: 'The quoted text is an example report title.',
    context: 'The quoted text is example report context.',
    action: 'The quoted text is example report action copy.',
    options: 'The quoted text is a choice label.',
  },
};

function normalizeHeading(text) {
  return text.replace(/<!--.*?-->|[`*]/g, '').trim()
    .replace(/^(?:\p{Extended_Pictographic}\uFE0F?\s+)?(?:\d+(?:\.\d+)*[.)、]?\s+)?/u, '')
    .replace(/[.!?。;,，]$/, '').replace(/\s+/g, ' ');
}

function seedTargets(entries) {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const targets = new Map();
  const headingPattern = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm;
  for (const entry of entries) {
    if (entry.entry_kind !== 'card') continue;
    const bodyKey = entry.content?.match(/^body_node_id:[^\n]*\{\{node_id:([^}]+)\}\}/m)?.[1];
    const body = byKey.get(bodyKey) ?? entry;
    const headings = new Set(
      [...maskSeedFences(body.content ?? '').matchAll(headingPattern)].map(([, title]) => normalizeHeading(title)),
    );
    for (const label of new Set([entry.key, entry.title, entry.title.replace(/\.md$/, '')])) {
      if (label === 'SKILL.md' || label === 'CATALOG.md') continue;
      const candidates = targets.get(label) ?? new Map();
      candidates.set(body.key, headings);
      targets.set(label, candidates);
    }
  }
  return targets;
}

function* sectionReferences(content, lang, targets) {
  // Keep a code span only when it can supply the document identifier beside a prose quotation.
  const prose = maskSeedProse(content).replace(new RegExp(`${codeToken}+`, 'g'), (masked, start) => {
    const original = content.slice(start, start + masked.length);
    return /^`+[\w.-]+`+$/.test(original) ? '`' + original.replaceAll('`', '') + '`' : masked;
  });
  const connector = lang === 'en' ? String.raw`(?:’s|'s)?[ \t]*` : cjkTarget[lang];
  const marked = new RegExp(`(${named})${connector}${ruleQualifier[lang]}${sectionMarker}`, 'g');
  for (const [, name, section] of prose.matchAll(marked)) yield [name, section];
  if (lang === 'en') {
    const forms = [
      /[“"]([^”"\n]+)[”"] (?:section )?(?:in|of) (`[\w.-]+`|[a-z][\w.-]+)/g,
      new RegExp(String.raw`(${named})(?:’s|'s| +) *(?:section +)?[“"]([^”"\n]+)[”"]`, 'g'),
    ];
    // Bare English words beside a quotation are ordinary prose unless the seed names them.
    const isTarget = (name) => name.startsWith('`') || /[.-][\w]/.test(name) || targets.has(name);
    for (const [, section, name] of prose.matchAll(forms[0])) {
      if (isTarget(name)) yield [name, section];
    }
    for (const [, name, section] of prose.matchAll(forms[1])) {
      if (isTarget(name)) yield [name, section];
    }
    for (const [, section, kind, name] of prose.matchAll(/[“"]([^”"\n]+)[”"] (?:section )?(?:in|of) (?:the )?(?:(card|document|skill) )?[“"]([^”"\n]+)[”"]/g)) {
      if (kind || targets.has(name)) yield [name, section];
    }
    return;
  }
  const quote = lang === 'zh-Hans' ? '[「“]([^」”\\n]+)[」”]' : '「([^」\\n]+)」';
  const form = new RegExp(`(${named})${cjkTarget[lang]}${quote}`, 'g');
  for (const [, name, section] of prose.matchAll(form)) yield [name, section];
  const titleForm = new RegExp(`${cjkTitle[lang].source}(?:${quote}|${sectionMarker})`, 'g');
  for (const [, name, kind, quotedSection, markedSection] of prose.matchAll(titleForm)) {
    // Unqualified quoted names can be prose quotations. Explicit card, document and skill names must resolve.
    if (kind || targets.has(name)) yield [name, quotedSection ?? markedSection];
  }
}

test('quoted section references resolve across all seed nodes and languages', { timeout: 60000 }, () => {
  const violations = [];
  for (const lang of completeLanguages) {
    const { entries } = readLocalizedSeed(defaultSeedPath, lang).seed;
    const targets = seedTargets(entries);
    const checked = new Set();
    for (const { key, content } of entries) {
      for (const [label, section] of sectionReferences(content ?? '', lang, targets)) {
        const name = label.replaceAll('`', '');
        const location = `${lang} ${key} → ${name} 「${section}」`;
        if (checked.has(location)) continue;
        checked.add(location);
        const candidates = targets.get(name);
        if (candidates?.size === 1) {
          const [[target, headings]] = candidates;
          if (!headings.has(normalizeHeading(section))) violations.push(`missing heading: ${location} (${target})`);
        } else if (!Object.hasOwn(unresolvedTargets[key] ?? {}, name)) {
          violations.push(`unresolved target: ${location}`);
        }
      }
    }
  }
  assert.equal(violations.length, 0, `${violations.length} violations\n${violations.join('\n')}`);
});
