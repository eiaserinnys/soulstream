import { readFileSync, readdirSync } from 'node:fs';

export function* localizedProse(lang) {
  const directory = new URL(`../../seed/locales/${lang}/`, import.meta.url);
  for (const file of readdirSync(directory)) {
    const source = new URL(file, directory);
    if (file.endsWith('.notes.md')) {
      yield { file, content: readFileSync(source, 'utf8') };
    } else if (file.endsWith('.json') && file !== 'installer.json') {
      const { entries } = JSON.parse(readFileSync(source, 'utf8'));
      for (const [key, { content }] of Object.entries(entries)) {
        yield { file, key, content };
      }
    }
  }
}

export const codeToken = '\uE000';

function mask(text, token = ' ') {
  return text.replace(/[^\n]/g, token);
}

export function maskSeedFences(markdown) {
  let fence;
  return markdown.split('\n').map((line) => {
    const container = line.replace(/^(?: {0,3}> ?)+/, '');
    if (fence) {
      const close = /^\s*(`+|~+)\s*$/.exec(container)?.[1];
      if (close?.[0] === fence[0] && close.length >= fence.length) fence = undefined;
      return mask(line);
    }
    const open = /^\s*(`{3,}(?!`)[^`]*|~{3,}.*)$/.exec(container);
    if (!open) return line;
    fence = /^`+|^~+/.exec(open[1])[0];
    return mask(line);
  }).join('\n');
}

export function maskSeedProse(markdown) {
  return maskSeedFences(markdown).replace(
    /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)|\{\{[^{}\n]+\}\}|<!--[\s\S]*?-->|\]\([^\n]*?\)|<\/?[a-zA-Z][\w-]*(?:\s+[^<>\n]*)?\s*\/?>|https?:\/\/[^\s<>"'()`（）「」“”，。]+/g,
    (token) => mask(token, token.startsWith('`') ? codeToken : '\uE001'),
  );
}

const japanese = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}々ー]';
const han = '\\p{Script=Han}';
const latin = '\\p{Script=Latin}';

export const japaneseSpacing = new RegExp(
  `(?<=${japanese}) +(?=[${latin}${codeToken}])|(?<=[${latin}${codeToken}]) +(?=${japanese})`, 'gu',
);

export const chineseBoundary = new RegExp(
  `(?<=${han}) *(?=[${latin}0-9${codeToken}])|(?<=[${latin}0-9${codeToken}]) *(?=${han})`, 'gu',
);

export function* proseParentheses(line) {
  const stack = [];
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '(' || char === '（') stack.push(index);
    if ((char === ')' || char === '）') && stack.length) {
      const start = stack.pop();
      yield { start, end: index, inside: line.slice(start + 1, index) };
    }
  }
}

export function parenthesisStyle(inside, lang) {
  const characters = lang === 'ja' ? japanese : han;
  if (new RegExp(characters, 'u').test(inside)) return ['（', '）'];
  if (/[\p{Script=Latin}0-9\uE000]/u.test(inside) && !/\p{Script=Hangul}/u.test(inside)) return ['(', ')'];
}
