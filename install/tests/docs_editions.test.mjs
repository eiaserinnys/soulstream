import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const languages = new Map([
  ['en', 'English'],
  ['ko', '한국어'],
  ['ja', '日本語'],
  ['zh-Hans', '简体中文'],
]);
const root = new URL('../../', import.meta.url);
const read = (url) => readFileSync(url, 'utf8');
const blocks = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*(?=\r?$)/gm;
const headings = /^(#{1,6})[ \t]+(.+?)\s*$/gm;
const ids = /^<a id="([^"]+)"><\/a>\r?$/gm;
const links = /(!?)\[[^\]\n]*\]\(([^)\s]+)\)/g;

function slug(heading) {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function explicitIds(prose) {
  return [...prose.matchAll(ids)].map((match) => match[1]);
}

function sections(prose) {
  return [...prose.matchAll(headings)].filter((match) => /^#{2,3}$/.test(match[1]));
}

function images(prose) {
  return [...prose.matchAll(links)].filter((match) => match[1]).map((match) => match[2]);
}

function checkLinks(file, prose) {
  for (const [, , target] of prose.matchAll(links)) {
    if (/^(?:[\w+.-]+:|\/\/)/.test(target)) continue;
    const url = new URL(target, file);
    const fragment = decodeURIComponent(url.hash.slice(1));
    url.hash = '';
    assert.ok(statSync(url).isFile(), `${file.pathname}: ${target} must point to a file`);
    if (!fragment) continue;

    const destination = read(url).replace(blocks, '');
    const anchors = /\.(ko|ja|zh-Hans)\.md$/.test(url.pathname)
      ? explicitIds(destination)
      : [...destination.matchAll(headings)].map((match) => slug(match[2]));
    assert.ok(anchors.includes(fragment), `${file.pathname}: unresolved anchor ${target}`);
  }
}

for (const base of ['README', 'docs/guide/installation']) {
  const filename = (language) => `${base}${language === 'en' ? '' : `.${language}`}.md`;
  const english = read(new URL(filename('en'), root));
  const englishProse = english.replace(blocks, '');
  const englishSections = sections(englishProse);

  for (const [language, label] of languages) {
    const path = filename(language);
    const file = new URL(path, root);
    const switcher = [...languages].map(([edition, name]) => edition === language
      ? `**${label}**`
      : `[${name}](${filename(edition).split('/').at(-1)})`).join(' | ');

    test(`${path} links to every edition at the top`, () => {
      const text = read(file);
      assert.equal(text.split(/\r?\n/)[2], switcher);
      checkLinks(file, switcher);
    });

    test(`${path} preserves code, images, and section order and resolves links`, () => {
      const text = read(file);
      const prose = text.replace(blocks, '');
      assert.deepEqual(text.match(blocks), english.match(blocks));
      assert.deepEqual(images(prose), images(englishProse));

      const localSections = sections(prose);
      assert.deepEqual(localSections.map((match) => match[1]), englishSections.map((match) => match[1]));
      if (language !== 'en') {
        const anchors = englishSections.map((match) => slug(match[2]));
        assert.deepEqual(explicitIds(prose), anchors);
        for (const [index, match] of localSections.entries()) {
          assert.ok(prose.slice(0, match.index).replace(/\r?\n$/, '').endsWith(`<a id="${anchors[index]}"></a>`),
            `${path}: missing anchor immediately before ${match[2]}`);
        }
      }

      checkLinks(file, prose);
    });

    if (language !== 'ko') {
      test(`${path} keeps Hangul in the language switcher only`, () => {
        const body = read(file).split(/\r?\n/).filter((line) => line !== switcher).join('\n');
        assert.doesNotMatch(body, /\p{Script=Hangul}/u);
      });
    }
  }
}
