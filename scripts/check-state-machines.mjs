/*
 * 상태 기계 등록부 검사. 리포 루트(현재 디렉터리)를 본다.
 * 사용법: node scripts/check-state-machines.mjs
 * 등록부: scripts/state-machines.registry.json
 * 위반 한 건은 `<규칙>: <항목>  → <고치는 법>` 한 줄로 찍는다. 위반이 없으면 아무것도 찍지 않는다.
 * 종료 코드: 0 위반 없음, 1 위반 있음, 2 읽을 수 없는 입력(등록부 JSON 오류, 원천 파일 없음).
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const KINDS = new Set(['xstate', 'sql', 'value']);
const STATE_COLUMN = /^(?:state|status|phase)$|_(?:state|status|phase)$/;
const STORE_PATTERN = /^(pg|sqlite):(\w+)\.(\w+)$/;
const TABLE_KEYWORDS = /^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE|LIKE)$/i;
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unquote(name) {
  return name.replace(/"/g, '').replace(/^public\./, '');
}

function stripLineComments(text) {
  return text.replace(/(^|\s)--[^\n]*/gm, '$1');
}

function matchingClose(text, open) {
  const pairs = { '(': ')', '[': ']' };
  const start = text[open];
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (character === "'") {
      const close = text.indexOf("'", index + 1);
      if (close === -1) return -1;
      index = close;
    } else if (character === start) {
      depth += 1;
    } else if (character === pairs[start]) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function splitTopLevel(body) {
  const items = [];
  let depth = 0;
  let begin = 0;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (character === "'") {
      const close = body.indexOf("'", index + 1);
      if (close === -1) break;
      index = close;
    } else if (character === '(' || character === '[') {
      depth += 1;
    } else if (character === ')' || character === ']') {
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      items.push(body.slice(begin, index));
      begin = index + 1;
    }
  }
  items.push(body.slice(begin));
  return items;
}

function literals(text) {
  return [...text.matchAll(/'([^'\\]*)'|"([^"\\]*)"/g)].map((match) => match[1] ?? match[2]);
}

function checksIn(text, table, base, out) {
  for (const match of text.matchAll(/CHECK\s*\(\s*"?(\w+)"?\s+(?:IS\s+NULL\s+OR\s+"?\w+"?\s+)?IN\s*\(([^)]*)\)/gi)) {
    out.push({ table, column: match[1], values: new Set(literals(match[2])), pos: base + match.index });
  }
}

/** DDL 글에서 TEXT 상태 꼴 칸과 CHECK 값 목록을 뽑는다. */
export function parseDdl(rawText) {
  const text = stripLineComments(rawText);
  const columns = [];
  const checks = [];
  const problems = [];
  const createHead = /CREATE\s+(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMP|TEMPORARY)\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"?\w+"?\.)?"?\w+"?)\s*\(/gi;
  for (const head of text.matchAll(createHead)) {
    const table = unquote(head[1]);
    const open = head.index + head[0].length - 1;
    const close = matchingClose(text, open);
    if (close === -1) {
      problems.push(table);
      continue;
    }
    const body = text.slice(open + 1, close);
    for (const item of splitTopLevel(body)) {
      const column = item.trim().match(/^"?(\w+)"?\s+TEXT\b(?!\s*\[)/i);
      if (column && !TABLE_KEYWORDS.test(column[1]) && STATE_COLUMN.test(column[1])) {
        columns.push({ table, column: column[1] });
      }
    }
    checksIn(body, table, open, checks);
  }
  const alterHead = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:"?\w+"?\.)?"?\w+"?)\s/gi;
  for (const head of text.matchAll(alterHead)) {
    const table = unquote(head[1]);
    const begin = head.index + head[0].length;
    const rest = text.slice(begin);
    const end = rest.search(/;|`|"|ALTER\s+TABLE/i);
    const segment = end === -1 ? rest : rest.slice(0, end);
    for (const added of segment.matchAll(/ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?\s+TEXT\b(?!\s*\[)/gi)) {
      if (STATE_COLUMN.test(added[1])) columns.push({ table, column: added[1] });
    }
    checksIn(segment, table, begin, checks);
  }
  return { columns, checks, problems };
}

/** TS 글에서 상수 배열이나 글자 유니온 타입의 값 목록을 뽑는다. 못 읽으면 null. */
export function extractValues(text, name) {
  const decl = new RegExp(`\\b(const|type)\\s+${escapeRegExp(name)}\\b[^=;]*=`).exec(text);
  if (!decl) return null;
  const after = decl.index + decl[0].length;
  let span;
  if (decl[1] === 'const') {
    const open = text.indexOf('[', after);
    if (open === -1) return null;
    const close = matchingClose(text, open);
    if (close === -1) return null;
    span = text.slice(open, close + 1);
  } else {
    const end = text.indexOf(';', after);
    span = text.slice(after, end === -1 ? text.length : end);
  }
  const values = new Set(literals(span));
  return values.size === 0 ? null : values;
}

function globToRegExp(glob) {
  const source = glob
    .split('**')
    .map((part) => part.split('*').map(escapeRegExp).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${source}$`);
}

function clauseEnd(text, start) {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === '(' || character === '{' || character === '[') {
      depth += 1;
    } else if (character === ')' || character === '}' || character === ']') {
      depth -= 1;
      if (depth < 0) return index;
    } else if (depth === 0) {
      if (character === ';' || character === '`') return index;
      if (/\b(?:WHERE|RETURNING|FROM)\b/iy.test(text.slice(index, index + 9)) && /\W/.test(text[index - 1] ?? ' ')) return index;
    }
  }
  return text.length;
}

/** 이 글이 table의 column을 쓰는지(UPDATE의 SET, INSERT INTO, 동적 SET) 알려 준다. */
export function writesColumn(text, table, column) {
  const name = `(?:public\\.)?"?${escapeRegExp(table)}"?(?!\\w)`;
  if (new RegExp(`\\b(?:INSERT(?:\\s+OR\\s+\\w+)?|REPLACE)\\s+INTO\\s+${name}`, 'i').test(text)) return true;
  const update = new RegExp(`\\bUPDATE\\s+(?:OR\\s+\\w+\\s+)?(?:ONLY\\s+)?${name}`, 'gi');
  for (const head of text.matchAll(update)) {
    const rest = text.slice(head.index + head[0].length);
    const set = /^\s+(?:(?:AS\s+)?\w+\s+)?SET\b/i.exec(rest);
    if (!set) continue;
    const clause = rest.slice(set[0].length, clauseEnd(rest, set[0].length));
    if (/\$\{\s*sql\(/.test(clause)) return true;
    if (new RegExp(`(?<![\\w.$])"?${escapeRegExp(column)}"?\\s*=(?!=)`).test(clause)) return true;
  }
  return false;
}

function createsMachine(text) {
  const code = text.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n');
  return /\.\s*createMachine\s*\(/.test(code);
}

function line(rule, item, fix) {
  return `${rule}: ${item}  → ${fix}`;
}

function shapeViolations(machines) {
  const out = [];
  const ids = new Set();
  const stores = new Set();
  for (const entry of machines) {
    const label = entry.id ?? JSON.stringify(entry);
    if (!entry.id || ids.has(entry.id)) out.push(line('registry-shape', label, 'id를 채우고 중복 없이 한 번만 쓴다'));
    ids.add(entry.id);
    if (!KINDS.has(entry.kind)) out.push(line('registry-shape', label, 'kind는 xstate, sql, value 중 하나로 쓴다'));
    if (!entry.store || stores.has(entry.store)) out.push(line('registry-shape', `${label} store=${entry.store}`, 'store를 채우고 항목마다 하나씩만 쓴다'));
    stores.add(entry.store);
    if (entry.kind === 'sql' && !(Array.isArray(entry.writers) && entry.writers.length > 0)) {
      out.push(line('registry-shape', label, 'sql 항목은 writers(파일 경로나 폴더 glob)를 적는다'));
    }
    if (entry.kind === 'value' && !(typeof entry.note === 'string' && entry.note.trim())) {
      out.push(line('value-note', label, 'value 항목은 상태 기계가 아닌 까닭을 note 한 줄로 적는다'));
    }
    if ((entry.kind === 'sql' || entry.kind === 'value') && !STORE_PATTERN.test(entry.store ?? '')) {
      out.push(line('registry-shape', `${label} store=${entry.store}`, 'store는 pg:표.칸 또는 sqlite:표.칸으로 쓴다'));
    }
  }
  return out;
}

function sourceStores(schemaSql, sqliteFiles, out) {
  const found = new Map();
  const checks = new Map();
  const absorb = (dialect, text, origin) => {
    const parsed = parseDdl(text);
    for (const table of parsed.problems) out.push(line('ddl-parse', `${origin} ${table}`, 'CREATE TABLE 괄호가 닫히지 않아 읽을 수 없다'));
    for (const { table, column } of parsed.columns) found.set(`${dialect}:${table}.${column}`, origin);
    for (const { table, column, values, pos } of parsed.checks) {
      const key = `${dialect}:${table}.${column}`;
      const list = checks.get(key) ?? [];
      list.push({ values, pos });
      checks.set(key, list);
    }
  };
  absorb('pg', schemaSql, 'schema.sql');
  for (const file of sqliteFiles) absorb('sqlite', file.text, file.path);
  const latest = new Map();
  for (const [key, list] of checks) latest.set(key, list.sort((a, b) => a.pos - b.pos).at(-1).values);
  return { found, latest };
}

function diff(left, right) {
  return [...left].filter((value) => !right.has(value)).sort();
}

/** 등록부와 원천 글을 받아 위반 줄 목록을 돌려준다. 파일 읽기는 하지 않는다. */
export function checkStateMachines({ registry, schemaSql, sqliteFiles = [], srcFiles, valueFiles, exists }) {
  const machines = registry.machines;
  const out = shapeViolations(machines);
  const { found, latest } = sourceStores(schemaSql, sqliteFiles, out);

  const machineFiles = new Set(srcFiles.filter((file) => createsMachine(file.text)).map((file) => file.path));
  const registeredMachines = new Set(machines.filter((entry) => entry.kind === 'xstate').map((entry) => entry.store));
  for (const path of [...machineFiles].sort()) {
    if (!registeredMachines.has(path)) out.push(line('unregistered', path, 'createMachine 파일을 등록부에 kind xstate 항목으로 올린다'));
  }
  for (const store of [...registeredMachines].sort()) {
    if (!machineFiles.has(store)) out.push(line('registry-only', store, 'createMachine이 없는 파일이면 등록부에서 지운다'));
  }

  const registeredColumns = new Set(machines.filter((entry) => entry.kind !== 'xstate').map((entry) => entry.store));
  for (const store of [...found.keys()].sort()) {
    if (!registeredColumns.has(store)) {
      out.push(line('unregistered', `${store} (${found.get(store)})`, '등록부에 kind sql(쓰는 곳 writers 포함)이나 value(note 포함)로 올린다'));
    }
  }
  for (const store of [...registeredColumns].sort()) {
    if (!found.has(store)) out.push(line('registry-only', store, '원천 DDL에 없는 칸이면 등록부에서 지운다'));
  }

  for (const entry of machines) {
    if (entry.guard && !exists(entry.guard)) out.push(line('guard-missing', `${entry.id} ${entry.guard}`, 'guard는 실제로 있는 검사 시험 파일 경로로 쓴다'));
    if (entry.kind === 'xstate' || !entry.values) continue;
    const [path, name] = entry.values.split('#');
    const text = valueFiles[path];
    const values = text === undefined ? null : extractValues(text, name);
    if (!values) {
      out.push(line('values-source', `${entry.id} ${entry.values}`, '값 목록(상수 배열이나 글자 유니온 타입)을 읽을 수 있는 경로#이름으로 쓴다'));
      continue;
    }
    const check = latest.get(entry.store);
    if (!check) continue;
    const onlyCheck = diff(check, values);
    const onlyList = diff(values, check);
    if (onlyCheck.length > 0 || onlyList.length > 0) {
      out.push(line('values-mismatch', `${entry.store} CHECK에만 [${onlyCheck}], 목록에만 [${onlyList}]`, 'CHECK와 TS 값 목록을 같은 값으로 맞춘다'));
    }
  }

  for (const entry of machines.filter((item) => item.kind === 'sql' && STORE_PATTERN.test(item.store ?? ''))) {
    const [, , table, column] = STORE_PATTERN.exec(entry.store);
    const allowed = (entry.writers ?? []).map(globToRegExp);
    for (const file of srcFiles) {
      if (allowed.some((pattern) => pattern.test(file.path))) continue;
      if (writesColumn(file.text, table, column)) {
        out.push(line('writer-outside', `${file.path} → ${entry.store}`, `${entry.id}의 writers에 이 파일을 올리거나 쓰기를 writers 안의 저장소로 옮긴다`));
      }
    }
  }
  return out;
}

function listSources(root, roots) {
  const found = [];
  const visit = (rel) => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '__tests__' && entry.name !== 'tests' && entry.name !== 'e2e') visit(path);
      } else if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension)) && !entry.name.endsWith('.d.ts') && !entry.name.includes('.test.')) {
        found.push(path);
      }
    }
  };
  for (const rel of roots) {
    if (!existsSync(join(root, rel)) || !statSync(join(root, rel)).isDirectory()) throw new Error(`원천 폴더가 없다: ${rel}`);
    visit(rel);
  }
  return found.sort();
}

function main() {
  const root = process.cwd();
  const registry = JSON.parse(readFileSync(join(root, 'scripts', 'state-machines.registry.json'), 'utf8'));
  const { pgSchema, codeRoots, sqliteRoots } = registry.sources;
  const read = (rel) => readFileSync(join(root, rel), 'utf8');
  const srcFiles = listSources(root, codeRoots).map((path) => ({ path, text: read(path) }));
  const sqliteFiles = srcFiles.filter((file) => sqliteRoots.some((rel) => file.path.startsWith(`${rel}/`)));
  const valueFiles = {};
  for (const entry of registry.machines) {
    const path = entry.values?.split('#')[0];
    if (path && !(path in valueFiles) && existsSync(join(root, path))) valueFiles[path] = read(path);
  }
  const violations = checkStateMachines({
    registry,
    schemaSql: read(pgSchema),
    sqliteFiles,
    srcFiles,
    valueFiles,
    exists: (path) => existsSync(join(root, path)),
  });
  for (const item of violations) console.log(item);
  return violations.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`상태 기계 검사 오류: ${error.message}`);
    process.exitCode = 2;
  }
}
