import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const TEST_FILE = /\.test\.(?:ts|tsx|mts|mjs|js)$/;
export const IMPORT_LITERAL = /\b(?:import|export)\s+(?:[^;'"`]*?\bfrom\s*)?(['"`])([^'"`\n$]+)\1|\bimport\s*\(\s*(['"`])([^'"`\n$]+)\3\s*\)/g;

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git']);
const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

export function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function isNonProductionPath(name) {
  if (TEST_FILE.test(name)) return true;
  return name.split('/').some((segment) => segment === 'tests' || segment === '__tests__' || segment === 'e2e');
}

export function resolveFile(target) {
  const extension = path.extname(target);
  const extensions = ['.ts', '.tsx', '.mts', '.mjs', '.js', '.jsx'];
  const candidates = [target];
  if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) {
    candidates.push(...['.ts', '.tsx', '.mts', '.cts'].map((suffix) => target.slice(0, -extension.length) + suffix));
  } else if (!extension) {
    candidates.push(...extensions.map((suffix) => target + suffix));
    candidates.push(...extensions.map((suffix) => path.join(target, `index${suffix}`)));
  }
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

export function resolveSpecifier(file, specifier, packages) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return resolveFile(path.resolve(path.dirname(file), specifier));
  }
  const parts = specifier.split('/');
  const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const pkg = packages.get(name);
  if (!pkg) return undefined;
  const subpath = parts.slice(name.startsWith('@') ? 2 : 1).join('/');
  let target;
  if (subpath) {
    const exported = pkg.manifest.exports?.[`./${subpath}`];
    if (exported !== undefined) target = exported;
    else if (!pkg.manifest.exports) target = path.resolve(pkg.directory, subpath);
    else return undefined;
  } else {
    target = pkg.manifest.exports?.['.'] ?? pkg.manifest.main;
  }
  if (target && typeof target === 'object') target = [target.import, target.default, target.types].find((value) => typeof value === 'string');
  if (typeof target !== 'string') return undefined;
  return resolveFile(path.resolve(pkg.directory, target));
}

function deriveMissingTarget(file, specifier, packages, i18nDirectory) {
  let base;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    base = path.resolve(path.dirname(file), specifier);
  } else {
    const parts = specifier.split('/');
    const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    const pkg = packages.get(name);
    if (!pkg || pkg.manifest.exports) return undefined;
    const subpath = parts.slice(name.startsWith('@') ? 2 : 1).join('/');
    if (!subpath) return undefined;
    base = path.resolve(pkg.directory, subpath);
  }
  if (!base.startsWith(i18nDirectory + path.sep)) return undefined;
  if (/\.[cm]?jsx?$/.test(base)) return base.replace(/\.[cm]?jsx?$/, '.ts');
  if (!path.extname(base)) return base + '.ts';
  return base;
}

function addMapValue(map, key, value) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
}

function addEdge(map, target, edge) {
  if (!map.has(target)) map.set(target, new Map());
  map.get(target).set(`${edge.consumer}\0${edge.importerFile}`, edge);
}

export function buildDependencyGraph({ root, workspace, files }) {
  const directories = new Set([...workspace.values()].map((pkg) => pkg.directory));
  const appDirectory = path.join(root, 'soul-app');
  if (existsSync(path.join(appDirectory, 'package.json'))) directories.add(appDirectory);
  const i18nDirectory = path.join(root, 'packages', 'i18n');

  function owner(file) {
    const [first, second] = rel(root, file).split('/');
    const top = path.join(root, first);
    if (directories.has(top)) return top;
    const nested = second && path.join(top, second);
    if (directories.has(nested) || (first === 'plugins' && second)) return nested;
    return file.replace(SOURCE_FILE, '');
  }

  const packageConsumers = new Map();
  for (const { directory, manifest } of workspace.values()) {
    const deps = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
    for (const name of Object.keys(deps)) {
      const dependency = workspace.get(name);
      if (dependency && dependency.directory !== directory) addMapValue(packageConsumers, dependency.directory, directory);
    }
  }

  const internalImporters = new Map();
  const crossImporters = new Map();
  const testReadersByFile = new Map();
  const filesByOwner = new Map();
  const consumedI18n = new Map();

  for (const name of files) {
    if (!SOURCE_FILE.test(name)) continue;
    if (name.split('/').some((segment) => SKIPPED_DIRS.has(segment))) continue;
    const file = path.join(root, name);
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const consumer = owner(file);
    addMapValue(filesByOwner, consumer, file);
    const text = readFileSync(file, 'utf8');
    if (!text.includes('import') && !text.includes('export')) continue;
    const nonProduction = isNonProductionPath(name);
    const seen = new Set();
    for (const match of text.matchAll(IMPORT_LITERAL)) {
      const specifier = match[2] ?? match[4];
      if (!specifier) continue;
      const target = resolveSpecifier(file, specifier, workspace)
        ?? deriveMissingTarget(file, specifier, workspace, i18nDirectory);
      if (!target || seen.has(target)) continue;
      seen.add(target);
      const targetOwner = owner(target);
      if (targetOwner === consumer) {
        if (!nonProduction) addMapValue(internalImporters, target, file);
        continue;
      }
      if (isWithin(i18nDirectory, target)) addMapValue(consumedI18n, consumer, target);
      if (nonProduction) addEdge(testReadersByFile, target, { consumer, importerFile: file });
      else addEdge(crossImporters, target, { consumer, importerFile: file });
    }
  }

  for (const consumer of [...(packageConsumers.get(i18nDirectory) ?? [])]) {
    if (consumedI18n.has(consumer)) packageConsumers.get(i18nDirectory).delete(consumer);
  }

  const i18nConsumers = new Set(consumedI18n.keys());
  for (const { directory, manifest } of workspace.values()) {
    const deps = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
    if (deps['@soulstream/i18n']) i18nConsumers.add(directory);
  }
  if (existsSync(appDirectory)) i18nConsumers.add(appDirectory);

  return {
    owner,
    i18nDirectory,
    internalImporters,
    crossImporters,
    testReadersByFile,
    packageConsumers,
    filesByOwner,
    consumedI18n,
    i18nConsumers,
  };
}

export function reverseImportClosure(graph, seedFile) {
  const reached = new Set([seedFile]);
  const queue = [seedFile];
  while (queue.length > 0) {
    const current = queue.pop();
    for (const importer of graph.internalImporters.get(current) ?? []) {
      if (reached.has(importer)) continue;
      reached.add(importer);
      queue.push(importer);
    }
  }
  return reached;
}

