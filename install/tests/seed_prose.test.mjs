import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readLocalizedSeed, defaultSeedPath } from '../seed/locales/seed.mjs';
import {
  chineseBoundary, codeToken, japaneseSpacing, localizedProse,
  maskSeedFences, maskSeedProse, parenthesisStyle, proseParentheses,
} from './support/seed_prose.mjs';

const pasRoleKey = 'seosoyoung.rules_pas.pas_role';
const sectionReferences = {
  ko: [/\bpas-role\.md`? *(?:의 *)?「([^」\n]+)」/g],
  en: [
    /["“]([^"”\n]+)["”](?: section)? in `?pas-role\.md\b/g,
    /\bpas-role\.md`?(?:'s|’s)? *(?:section +)?["“]([^"”\n]+)["”]/g,
    /(?:the |how to )(incidental repair guidance|guidance on assigned-card notices|guidance on separate issues from assignees|handle assigned-card notices) in `pas-role\.md`/g,
  ],
  ja: [/\bpas-role\.md`? *(?:の *)?「([^」\n]+)」/g],
  'zh-Hans': [/\bpas-role\.md`? *中?的? *[“「]([^”」\n]+)[”」]/g],
};

test('PAS role section references resolve across all seed nodes and languages', () => {
  const missing = [];
  for (const [lang, references] of Object.entries(sectionReferences)) {
    const entries = JSON.parse(readLocalizedSeed(defaultSeedPath, lang).bytes).entries;
    const role = maskSeedFences(entries.find(({ key }) => key === pasRoleKey).content);
    const headings = new Set(
      [...role.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm)].map((match) => match[1]),
    );
    for (const { key, content } of entries) {
      const prose = maskSeedFences(content ?? '');
      for (const [, heading] of references.flatMap((pattern) => [...prose.matchAll(pattern)])) {
        if (!headings.has(heading)) missing.push(`${lang} ${key}: ${heading}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

function checkProse(lang, inspect) {
  const violations = [];
  for (const { file, key, content } of localizedProse(lang)) {
    const lines = maskSeedProse(content).split('\n');
    const originalLines = content.split('\n');
    for (const [index, line] of lines.entries()) {
      for (const reason of inspect(line)) {
        const location = key ? `${file}:${key}` : file;
        violations.push(`${location}:${index + 1}: ${reason}: ${originalLines[index].trim()}`);
      }
    }
  }
  assert.equal(violations.length, 0, `${violations.length} violations\n${violations.slice(0, 5).join('\n')}`);
}

function* parenthesisViolations(line, lang) {
  for (const { start, end, inside } of proseParentheses(line)) {
    const expected = parenthesisStyle(inside, lang);
    if (!expected) continue;
    const [open, close] = expected;
    if (line[start] !== open || line[end] !== close) yield 'parenthesis width';
    if (lang !== 'zh-Hans') continue;
    const before = /\p{Script=Han}( *)$/u.exec(line.slice(0, start));
    const after = /^( *)\p{Script=Han}/u.exec(line.slice(end + 1));
    const padding = open === '(' ? 1 : 0;
    if ((before && before[1].length !== padding) || (after && after[1].length !== padding)) {
      yield 'spacing next to parentheses';
    }
    const leftPadding = inside.startsWith(' ') && inside.trimStart().startsWith(codeToken);
    const rightPadding = inside.endsWith(' ') && inside.trimEnd().endsWith(codeToken);
    if (open === '(' && (leftPadding || rightPadding)) {
      yield 'padding around code inside parentheses';
    }
  }
}

test('English seed prose uses curly quotes and apostrophes', () => {
  checkProse('en', function* (line) {
    if (line.includes('"')) yield 'straight double quote';
    if (/[\p{L}\uE000]'\p{L}|s'(?=[ .,;:!?)}\]]|$)/u.test(line)) yield 'straight apostrophe';
  });
});

test('Japanese seed prose uses Japanese spacing and parentheses', () => {
  checkProse('ja', function* (line) {
    if ([...line.matchAll(japaneseSpacing)].length) yield 'spacing at a Japanese boundary';
    yield* parenthesisViolations(line, 'ja');
  });
});

test('Simplified Chinese seed prose uses Chinese spacing and parentheses', () => {
  checkProse('zh-Hans', function* (line) {
    if ([...line.matchAll(chineseBoundary)].some(([gap]) => gap !== ' ')) yield 'spacing at a Chinese boundary';
    yield* parenthesisViolations(line, 'zh-Hans');
  });
});
