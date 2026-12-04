import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { matchesGlob, posix } from 'node:path';

const CONFIG_PATH = 'scripts/doc-refs.config.json';
const LINE_NUMBERS = [
  /\(\s*L\d+(?:\s*[-–~,]\s*L?\d+)*\s*\)/g,
  /[\w-]\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|sql|sh|ps1|swift|json|ya?ml|toml|md):L?\d+/g,
];
const FENCE = /^\s*(`{3,}|~{3,})/;
const CODE_SPAN = /(`+)(.+?)\1/g;
const LINKS = [/\]\(\s*(<[^>]*>|[^()\s]+)(?:\s+["'][^)]*)?\)/g, /^\s*\[[^\]^]+\]:\s*(<[^>]*>|\S+)/g];
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const PLACEHOLDER = /[*?{}<>$[\]|…]|\.\.\./;
const PNPM_COMMANDS = new Set([
  'add', 'approve-builds', 'audit', 'bin', 'config', 'create', 'dedupe', 'deploy', 'dlx', 'env', 'exec', 'fetch',
  'i', 'import', 'init', 'install', 'licenses', 'link', 'list', 'ls', 'outdated', 'pack', 'patch', 'publish',
  'prune', 'rebuild', 'remove', 'rm', 'root', 'setup', 'store', 'unlink', 'up', 'update', 'why',
]);
const DIRECTORY_FLAGS = new Set(['-C', '--dir', '--prefix']);
const FILTER_FLAGS = new Set(['-F', '--filter']);

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const read = (path) => readFileSync(posix.join(root, path), 'utf8');
const config = JSON.parse(read(CONFIG_PATH));
const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  .split('\0').filter((file) => file && existsSync(posix.join(root, file)));
const tracked = new Set(files);
for (const file of files) {
  for (let parent = posix.dirname(file); parent !== '.'; parent = posix.dirname(parent)) tracked.add(parent);
}
const topLevel = new Set(files.map((file) => file.split('/')[0]));
const matchesAny = (path, patterns) => patterns.some((pattern) => matchesGlob(path, pattern));
const manifests = new Map(files.filter((file) => posix.basename(file) === 'package.json')
  .map((file) => [posix.dirname(file), JSON.parse(read(file))]));

function exists(path) {
  const normalized = posix.normalize(path).replace(/\/$/, '');
  return normalized === '.' || tracked.has(normalized) || matchesAny(normalized, config.allowedPaths);
}

function missingPaths(code) {
  return code.split(/[\s"'`=()]+/)
    .map((word) => word.replace(/[:#].*$/, '').replace(/[.,;]+$/, ''))
    .filter((word) => word.includes('/') && topLevel.has(word.split('/')[0]) && !PLACEHOLDER.test(word))
    .filter((word) => !exists(word));
}

function scriptReference(words) {
  const tool = /^(pnpm|npm)(@[\d.]+)?$/.exec(words[0])?.[1];
  if (!tool) return undefined;
  let directory;
  let filter;
  let explicit = false;
  for (let index = 1; index < words.length; index += 1) {
    const [flag, inline] = words[index].split(/=(.*)/s);
    if (DIRECTORY_FLAGS.has(flag)) directory = inline ?? words[++index];
    else if (FILTER_FLAGS.has(flag)) filter = inline ?? words[++index];
    else if (flag === '-r' || flag === '--recursive') return undefined;
    else if (flag === 'run' || flag === 'run-script') explicit = true;
    else if (!flag.startsWith('-')) {
      if (!explicit && (tool === 'npm' ? flag !== 'test' : PNPM_COMMANDS.has(flag))) return undefined;
      return /^[a-z][\w:.-]*$/i.test(flag) ? { script: flag, directory, filter } : undefined;
    }
  }
  return undefined;
}

function candidateManifests(document, { directory, filter }) {
  if (directory !== undefined) {
    const manifest = manifests.get(posix.normalize(directory).replace(/\/$/, ''));
    return manifest ? [manifest] : [];
  }
  if (filter !== undefined) return [...manifests.values()].filter((manifest) => manifest.name === filter);
  let nearest = posix.dirname(document);
  while (nearest !== '.' && !manifests.has(nearest)) nearest = posix.dirname(nearest);
  return [manifests.get(nearest), manifests.get('.')].filter(Boolean);
}

function missingScripts(document, code) {
  return code.split(/&&|\|\||[;|]/).flatMap((command) => {
    const words = command.trim().split(/\s+/);
    const start = words.findIndex((word) => /^(pnpm|npm)(@[\d.]+)?$/.test(word));
    const reference = start < 0 ? undefined : scriptReference(words.slice(start));
    if (!reference) return [];
    const candidates = candidateManifests(document, reference);
    if (candidates.length === 0 || candidates.some((manifest) => manifest.scripts?.[reference.script])) return [];
    return [reference.script];
  });
}

function missingLinks(document, text) {
  return LINKS.flatMap((pattern) => [...text.matchAll(pattern)])
    .map((match) => match[1].replace(/^<|>$/g, ''))
    .filter((target) => !URL_SCHEME.test(target) && !target.startsWith('#'))
    .filter((target) => {
      const path = decodeURI(target.replace(/[#?].*$/, ''));
      return !exists(path.startsWith('/') ? `.${path}` : posix.join(posix.dirname(document), path));
    });
}

function inspect(document) {
  const violations = [];
  let fence;
  read(document).split(/\r?\n/).forEach((line, index) => {
    const report = (rule, message) => violations.push(`${document}:${index + 1}: ${rule}: ${message}`);
    for (const match of LINE_NUMBERS.flatMap((pattern) => [...line.matchAll(pattern)])) {
      report('line-number', `"${match[0]}" will drift; remove the line number and keep the file and symbol name.`);
    }
    const marker = FENCE.exec(line)?.[1];
    if (marker && (!fence || marker.startsWith(fence))) {
      fence = fence ? undefined : marker;
      return;
    }
    const code = fence ? [line] : [...line.matchAll(CODE_SPAN)].map((match) => match[2]);
    for (const span of code) {
      for (const path of missingPaths(span)) {
        report('missing-path', `"${path}" is not tracked; point to the current path, delete the sentence, or add a build/runtime path to allowedPaths in ${CONFIG_PATH}.`);
      }
      for (const script of missingScripts(document, span)) {
        report('missing-script', `"${script}" is not a script in the referenced package.json; use an existing script or delete the command.`);
      }
    }
    if (!fence) {
      for (const target of missingLinks(document, line.replace(CODE_SPAN, ''))) {
        report('missing-link', `"${target}" does not resolve to a tracked file or folder; fix the link or delete it.`);
      }
    }
  });
  return violations;
}

const violations = files
  .filter((file) => matchesAny(file, config.include) && !matchesAny(file, config.exclude))
  .flatMap(inspect);
for (const violation of violations) console.log(violation);
process.exitCode = violations.length > 0 ? 1 : 0;
