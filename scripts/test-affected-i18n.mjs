import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const LOCALE_JSON = /^packages\/i18n\/src\/locales\/([^/]+)\/([^/]+)\.json$/;
const ENTRY_FILE = /^packages\/i18n\/src\/(index|app|desktop|widget)\.ts$/;
const ENTRY_NAMES = ['index.ts', 'app.ts', 'desktop.ts', 'widget.ts'];
const LOCALE_IMPORT = /import\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s+from\s+["'](\.\/locales\/[^"']+\.json)["'];?/g;
const DICTIONARY_EXPORT = /export const ([A-Za-z_$][\w$]*Dictionaries|dictionaries)\s*=\s*/;
const MAX_CHANGED_KEYS = 50;

const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

export function isI18nSemanticFile(relPath) {
  return LOCALE_JSON.test(relPath) || ENTRY_FILE.test(relPath);
}

function flattenJson(value, prefix, out) {
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) flattenJson(item, prefix ? `${prefix}.${key}` : key, out);
  } else if (value !== undefined) {
    out.set(prefix, String(value));
  }
  return out;
}

function searchableConsumerFiles(graph) {
  const files = new Set();
  for (const directory of graph.i18nConsumers) {
    for (const file of graph.filesByOwner.get(directory) ?? []) files.add(file);
  }
  return [...files].sort();
}

function filesMatching(graph, predicate) {
  const found = new Set();
  for (const file of searchableConsumerFiles(graph)) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (predicate(text, file)) found.add(file);
  }
  return found;
}

function directImporters(graph, targetFile) {
  const files = new Set();
  for (const edge of graph.crossImporters.get(targetFile)?.values() ?? []) files.add(edge.importerFile);
  for (const edge of graph.testReadersByFile.get(targetFile)?.values() ?? []) files.add(edge.importerFile);
  return files;
}

function entryConsumerPackages(graph, entryFile) {
  const packages = new Set();
  const add = (edges) => {
    for (const edge of edges?.values() ?? []) {
      if (edge.consumer !== graph.i18nDirectory) packages.add(edge.consumer);
    }
  };
  add(graph.crossImporters.get(entryFile));
  add(graph.testReadersByFile.get(entryFile));
  return packages;
}

function parseObject(text, index) {
  let position = index;
  const skipTrivia = () => {
    while (position < text.length) {
      if (/\s/.test(text[position])) position += 1;
      else if (text.startsWith('//', position)) {
        const newline = text.indexOf('\n', position);
        position = newline === -1 ? text.length : newline + 1;
      } else if (text.startsWith('/*', position)) {
        const end = text.indexOf('*/', position + 2);
        position = end === -1 ? text.length : end + 2;
      } else break;
    }
  };
  const parseString = () => {
    const quote = text[position];
    position += 1;
    let value = '';
    while (position < text.length && text[position] !== quote) {
      if (text[position] === '\\') {
        value += text[position + 1] ?? '';
        position += 2;
      } else {
        value += text[position];
        position += 1;
      }
    }
    if (text[position] === quote) position += 1;
    return value;
  };
  const parseValue = () => {
    skipTrivia();
    if (text[position] === '{') return parseObjectValue();
    if (text[position] === '"' || text[position] === "'" || text[position] === '`') {
      return { kind: 'string', value: parseString() };
    }
    const start = position;
    while (position < text.length && /[\w$]/.test(text[position])) position += 1;
    return { kind: 'identifier', name: text.slice(start, position) };
  };
  const parseObjectValue = () => {
    position += 1;
    const object = {};
    while (position < text.length) {
      skipTrivia();
      if (text[position] === '}') {
        position += 1;
        break;
      }
      let key;
      if (text[position] === '"' || text[position] === "'" || text[position] === '`') key = parseString();
      else {
        const start = position;
        while (position < text.length && /[\w$]/.test(text[position])) position += 1;
        key = text.slice(start, position);
      }
      skipTrivia();
      if (text[position] === ':') position += 1;
      object[key] = parseValue();
      skipTrivia();
      if (text[position] === ',') {
        position += 1;
        continue;
      }
      if (text[position] === '}') {
        position += 1;
        break;
      }
      break;
    }
    return object;
  };
  const value = parseObjectValue();
  return { value, end: position };
}

function collectPaths(node, bindings, paths) {
  if (!node) return;
  if (node.kind === 'identifier') {
    const target = bindings.get(node.name);
    if (target) paths.add(target);
    return;
  }
  if (node.kind === 'string') return;
  if (typeof node === 'object') {
    for (const value of Array.isArray(node) ? node : Object.values(node)) collectPaths(value, bindings, paths);
  }
}

function analyzeEntrySource(text) {
  if (typeof text !== 'string') return undefined;
  const bindings = new Map();
  for (const match of text.matchAll(LOCALE_IMPORT)) {
    const clause = match[1];
    const localePath = match[2];
    if (clause.startsWith('{')) {
      const inner = clause.slice(1, -1);
      for (const part of inner.split(',')) {
        const item = part.trim();
        if (!item) continue;
        const alias = item.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
        if (alias) bindings.set(alias[2] ?? alias[1], localePath);
      }
    } else bindings.set(clause, localePath);
  }
  const stripped = text.replace(LOCALE_IMPORT, '');
  const match = DICTIONARY_EXPORT.exec(stripped);
  if (!match) return undefined;
  const objectStart = stripped.indexOf('{', match.index + match[0].length - 1);
  if (objectStart === -1) return undefined;
  const parsed = parseObject(stripped, objectStart);
  const mapping = new Map();
  for (const [lang, namespaces] of Object.entries(parsed.value)) {
    if (!namespaces || typeof namespaces !== 'object' || namespaces.kind) continue;
    for (const [namespace, node] of Object.entries(namespaces)) {
      const paths = new Set();
      collectPaths(node, bindings, paths);
      if (paths.size > 0) mapping.set(`${lang}|${namespace}`, [...paths].sort().join(','));
    }
  }
  let end = parsed.end;
  if (stripped[end] === ';') end += 1;
  const remainder = `${stripped.slice(0, match.index)}\n${stripped.slice(end)}`
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
  return { mapping, remainder };
}

function entriesImportingJson(root, graph, lang, ns, readBaseFile) {
  const entries = [];
  for (const entry of ENTRY_NAMES) {
    const relPath = `packages/i18n/src/${entry}`;
    const absolute = path.join(root, relPath);
    const text = existsSync(absolute) ? readFileSync(absolute, 'utf8') : readBaseFile(relPath);
    if (typeof text === 'string' && text.includes(`./locales/${lang}/${ns}.json`)) {
      entries.push(absolute);
    }
  }
  return entries;
}

function analyzeLocaleJson({ root, file, relPath, graph, readBaseFile, result }) {
  const [, lang, ns] = relPath.match(LOCALE_JSON);
  const oldText = readBaseFile(relPath);
  if (!existsSync(file)) {
    for (const entry of entriesImportingJson(root, graph, lang, ns, readBaseFile)) {
      for (const consumer of entryConsumerPackages(graph, entry)) result.fullConsumerPackages.add(consumer);
    }
    return;
  }
  const newText = readFileSync(file, 'utf8');
  if (oldText === undefined) {
    for (const importer of directImporters(graph, file)) result.consumerFiles.add(importer);
    return;
  }
  let oldValue;
  let newValue;
  try {
    oldValue = JSON.parse(oldText);
    newValue = JSON.parse(newText);
  } catch {
    for (const entry of entriesImportingJson(root, graph, lang, ns, readBaseFile)) {
      for (const consumer of entryConsumerPackages(graph, entry)) result.fullConsumerPackages.add(consumer);
    }
    return;
  }
  const oldFlat = flattenJson(oldValue, '', new Map());
  const newFlat = flattenJson(newValue, '', new Map());
  const modified = [];
  const deleted = [];
  const added = [];
  for (const [key, value] of oldFlat) {
    if (!newFlat.has(key)) deleted.push(key);
    else if (newFlat.get(key) !== value) modified.push(key);
  }
  for (const key of newFlat.keys()) if (!oldFlat.has(key)) added.push(key);
  if (deleted.length === 0 && modified.length === 0) {
    for (const importer of directImporters(graph, file)) result.consumerFiles.add(importer);
    return;
  }
  if (deleted.length + modified.length > MAX_CHANGED_KEYS) {
    for (const entry of entriesImportingJson(root, graph, lang, ns, readBaseFile)) {
      for (const consumer of entryConsumerPackages(graph, entry)) result.fullConsumerPackages.add(consumer);
    }
    return;
  }
  const patterns = new Set();
  for (const key of [...modified, ...deleted, ...added]) {
    const parts = key.split('.');
    patterns.add(`${ns}.${key}`);
    for (let index = 1; index < parts.length; index += 1) {
      patterns.add(`${ns}.${parts.slice(0, index).join('.')}.`);
    }
  }
  if (lang === 'ko') {
    for (const key of [...modified, ...deleted]) {
      const previous = oldFlat.get(key);
      if (typeof previous === 'string' && previous.length >= 2) patterns.add(previous);
    }
  }
  const list = [...patterns];
  for (const match of filesMatching(graph, (text) => list.some((pattern) => text.includes(pattern)))) {
    result.consumerFiles.add(match);
  }
  for (const importer of directImporters(graph, file)) result.consumerFiles.add(importer);
}

function analyzeEntry({ root, file, relPath, graph, readBaseFile, result }) {
  const oldText = readBaseFile(relPath);
  const newText = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const fallback = () => {
    for (const consumer of entryConsumerPackages(graph, file)) result.fullConsumerPackages.add(consumer);
  };
  if (newText === undefined || oldText === undefined) {
    fallback();
    return;
  }
  const oldInfo = analyzeEntrySource(oldText);
  const newInfo = analyzeEntrySource(newText);
  if (!oldInfo || !newInfo || oldInfo.remainder !== newInfo.remainder) {
    fallback();
    return;
  }
  const changed = [];
  const added = [];
  for (const [key, value] of oldInfo.mapping) {
    if (newInfo.mapping.get(key) !== value) changed.push(key);
  }
  for (const [key] of newInfo.mapping) {
    if (!oldInfo.mapping.has(key)) added.push(key);
  }
  if (changed.length === 0 && added.length === 0) return;
  const namespaces = new Set([...(changed.length === 0 ? [] : changed), ...added].map((key) => key.split('|')[1]));
  const patterns = [...namespaces].map((namespace) => new RegExp(`(?:^|[^\\w$])${namespace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));
  for (const match of filesMatching(graph, (text) => patterns.some((pattern) => pattern.test(text)))) {
    result.consumerFiles.add(match);
  }
}

export function analyzeI18nChange({ root, file, relPath, graph, readBaseFile }) {
  const result = { consumerFiles: new Set(), fullConsumerPackages: new Set() };
  if (LOCALE_JSON.test(relPath)) analyzeLocaleJson({ root, file, relPath, graph, readBaseFile, result });
  else if (ENTRY_FILE.test(relPath)) analyzeEntry({ root, file, relPath, graph, readBaseFile, result });
  for (const consumerFile of result.consumerFiles) {
    if (rel(graph.i18nDirectory, consumerFile).startsWith('..')) continue;
    result.consumerFiles.delete(consumerFile);
  }
  return result;
}
