import { runWorkspaceScript } from './local-command.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decidePostgresTests, excludeDockerOnlyPostgresTests, isDockerOnlyPostgresTestFile, isPostgresTestFile } from '../packages/db-schema/scripts/postgres-test-policy.mjs';
import { buildDependencyGraph, isWithin, resolveSpecifier, reverseImportClosure, TEST_FILE } from './test-affected-graph.mjs';
import { analyzeI18nChange, isI18nSemanticFile } from './test-affected-i18n.mjs';

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git']);
const URL_LITERAL = /new URL\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`$\n]*)`)\s*,\s*import\.meta\.url\s*,?\s*\)/g;
const IMPORT_LITERAL = /\b(?:import|export)\s+(?:[^;'"`]*?\bfrom\s*)?(['"`])([^'"`\n$]+)\1|\bimport\s*\(\s*(['"`])([^'"`\n$]+)\3\s*\)/g;
const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:/i;

class InputError extends Error {}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new InputError(`git ${args.join(' ')} 실패: ${result.stderr.trim()}`);
  return result.stdout;
}

function parseArgs(argv) {
  const options = { base: 'origin/main', list: false };
  let hasBase = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--list') options.list = true;
    else if (argv[index] === '--strict-missing-deps') options.strictMissingDeps = true;
    else if (argv[index] === '--base' && argv[index + 1] && !argv[index + 1].startsWith('--')) {
      options.base = argv[++index];
      hasBase = true;
    } else if (argv[index] === '--files' && !options.files) {
      options.files = [];
      while (argv[index + 1] && !argv[index + 1].startsWith('--')) options.files.push(argv[++index]);
    } else throw new InputError('사용법: node scripts/test-affected.mjs [--base <ref>] [--list] [--strict-missing-deps] | --files <경로...>');
  }
  if (options.files && (options.files.length === 0 || options.list || hasBase)) {
    throw new InputError('--files에는 경로가 필요하며 --base, --list와 함께 쓸 수 없다');
  }
  return options;
}

function repositoryRoot() {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (result.status !== 0) throw new InputError('git 저장소 안에서 부른다');
  return path.resolve(result.stdout.trim());
}

function changedFiles(root, mergeBase) {
  const split = (output) => output.split('\0').filter(Boolean);
  const names = [
    ...split(git(root, ['diff', '--name-only', '--no-renames', '-z', mergeBase])),
    ...split(git(root, ['ls-files', '--others', '--exclude-standard', '-z'])),
  ];
  return [...new Set(names)].sort().map((name) => path.join(root, name));
}

function workspaceDirectories(root) {
  const lines = readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8').split('\n');
  const patterns = [];
  let inPackages = false;
  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) inPackages = true;
    else if (/^\S/.test(line)) inPackages = false;
    else if (inPackages) {
      const item = line.match(/^\s*-\s*['"]?([^'"\s]+)['"]?\s*$/);
      if (item) patterns.push(item[1]);
    }
  }
  const directories = [];
  for (const pattern of patterns) {
    if (pattern.endsWith('/*')) {
      const parent = path.join(root, pattern.slice(0, -2));
      if (!existsSync(parent)) continue;
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) directories.push(path.join(parent, entry.name));
      }
    } else {
      directories.push(path.join(root, pattern));
    }
  }
  return directories.filter((directory) => existsSync(path.join(directory, 'package.json'))).sort();
}

function vitestPackages(root) {
  return workspaceDirectories(root).filter((directory) => {
    const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    return Boolean(manifest.dependencies?.vitest || manifest.devDependencies?.vitest);
  });
}

function testFilesUnder(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) found.push(...testFilesUnder(full));
    } else if (TEST_FILE.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

function readSources(root, testFile, text = readFileSync(testFile, 'utf8')) {
  const sources = [];
  for (const match of text.matchAll(URL_LITERAL)) {
    const literal = match[1] ?? match[2] ?? match[3];
    if (ABSOLUTE_URL.test(literal)) continue;
    const target = path.resolve(fileURLToPath(new URL(literal, pathToFileURL(testFile))));
    const isDirectory = literal.endsWith('/') || (existsSync(target) && statSync(target).isDirectory());
    if (isDirectory) {
      const relative = path.relative(root, target);
      const depth = relative === '' ? 0 : relative.split(path.sep).length;
      if (relative.startsWith('..') || depth <= 1) continue;
    }
    sources.push({ target, isDirectory });
  }
  return sources;
}

function readerMatches(root, packages, changed) {
  const matches = [];
  for (const directory of packages) {
    for (const testFile of testFilesUnder(directory)) {
      for (const { target, isDirectory } of readSources(root, testFile)) {
        for (const file of changed) {
          if (file === target || (isDirectory && isWithin(target, file))) matches.push({ directory, testFile, file });
        }
      }
    }
  }
  return matches;
}

const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

function workspacePackages(root) {
  return new Map(workspaceDirectories(root).map((directory) => {
    const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    return [manifest.name, { directory, manifest }];
  }).filter(([name]) => name));
}

function printAffected(root, names) {
  const files = [...new Set(names.map((name) => path.resolve(root, name)).filter((file) => existsSync(file)))];
  const packages = workspacePackages(root);
  const tests = git(root, ['ls-files', '-z']).split('\0').filter((name) =>
    TEST_FILE.test(name) && !name.split('/').some((part) => SKIPPED_DIRS.has(part)));
  const output = new Set();
  for (const name of tests) {
    const testFile = path.join(root, name);
    if (!existsSync(testFile)) continue;
    const text = readFileSync(testFile, 'utf8');
    for (const match of text.matchAll(IMPORT_LITERAL)) {
      const target = resolveSpecifier(testFile, match[2] ?? match[4], packages);
      if (target && files.includes(target)) output.add(`affected\t${name}\timport\t${rel(root, target)}`);
    }
    for (const { target, isDirectory } of readSources(root, testFile, text)) {
      for (const file of files) {
        if (file === target || (isDirectory && isWithin(target, file))) {
          output.add(`affected\t${name}\treads\t${rel(root, file)}`);
        }
      }
    }
  }
  for (const line of [...output].sort()) console.log(line);
}

const appImports = new Set(['chat-ui', 'i18n', 'search-contract', 'soul-ui', 'wire-schema']);
const config = /^(?:tsconfig.*\.json|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|package-lock\.json|(?:jest|vitest|vite)\.config\..+)$/;

const fullSuiteInputs = new Set([
  'soul-app/app.json',
  'soul-app/eas.json',
  'soul-app/jest.setup.js',
  'soul-app/scripts/jest-chat-ui-resolver.cjs',
  'chrome-extension/test/setup.ts',
]);
const cardRenderer = 'plugins/chatgpt-card-renderer';
const standaloneTests = new Map([
  ['install', 'tests/*.test.mjs'],
  ['portable-node', 'tests/*.test.mjs'],
  ['.github/scripts', 'check-ci-paths.test.mjs'],
  [cardRenderer, 'test/*.test.ts'],
]);
const appJest = 'node_modules/jest/bin/jest.js';

const sourceFile = /\.[cm]?[jt]sx?$/;

function plan(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']).trim();
  const changed = changedFiles(root, mergeBase);
  const workspace = workspacePackages(root);
  const packages = vitestPackages(root);
  const matches = readerMatches(root, packages, changed);
  const postgres = decidePostgresTests();
  const deferred = new Set();
  const deferredDockerOnly = new Set();
  const excludeDockerOnly = !postgres.excludePostgres
    && matches.some(({ testFile }) => isDockerOnlyPostgresTestFile(testFile))
    && excludeDockerOnlyPostgresTests();
  const selected = new Map();
  const app = path.join(root, 'soul-app');
  const scripts = path.join(root, 'scripts');
  const testable = new Set([...workspace.values()].filter(pkg => pkg.manifest.scripts?.test).map(pkg => pkg.directory));
  const files = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const graph = buildDependencyGraph({ root, workspace, files });
  const { owner, i18nDirectory } = graph;
  const readBaseFile = (relPath) => {
    const result = spawnSync('git', ['-C', root, 'show', `${mergeBase}:${relPath}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : undefined;
  };
  const workspaceDependencies = new Map();
  for (const { directory, manifest } of workspace.values()) {
    const deps = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
    const found = new Set();
    for (const name of Object.keys(deps)) {
      const dependency = workspace.get(name);
      if (dependency) found.add(dependency.directory);
    }
    workspaceDependencies.set(directory, found);
  }

  const appRoots = new Set([...workspace.values()].map(pkg => pkg.directory)
    .filter(directory => path.dirname(directory) === path.join(root, 'packages') && appImports.has(path.basename(directory))));
  for (const directory of appRoots) {
    for (const dependency of workspaceDependencies.get(directory) ?? []) {
      if (existsSync(path.join(dependency, 'package.json'))) appRoots.add(dependency);
    }
  }

  function select(directory, file, full) {
    if (!selected.has(directory)) selected.set(directory, { files: new Set(), full: false });
    const selection = selected.get(directory);
    selection.full ||= full;
    selection.files.add(file);
  }

  function propagateGraph(originFile, full, { fileSeeds = [], packageSeeds = [] }) {
    const fileQueue = [...fileSeeds];
    const packageQueue = [...packageSeeds];
    const seenFiles = new Set();
    const seenPackages = new Set();
    let covers = false;
    const note = (consumer) => {
      if (packages.includes(consumer) || testable.has(consumer)) covers = true;
    };
    const enqueueFile = (consumer, importerFile) => {
      note(consumer);
      select(consumer, originFile, full);
      fileQueue.push({ directory: consumer, seedFile: importerFile });
    };
    while (fileQueue.length > 0 || packageQueue.length > 0) {
      if (fileQueue.length > 0) {
        const { directory, seedFile } = fileQueue.shift();
        const key = `${directory}\0${seedFile}`;
        if (seenFiles.has(key)) continue;
        seenFiles.add(key);
        for (const target of reverseImportClosure(graph, seedFile)) {
          for (const edge of graph.crossImporters.get(target)?.values() ?? []) enqueueFile(edge.consumer, edge.importerFile);
          for (const edge of graph.testReadersByFile.get(target)?.values() ?? []) {
            note(edge.consumer);
            select(edge.consumer, originFile, full);
          }
        }
        for (const consumer of graph.packageConsumers.get(directory) ?? []) {
          note(consumer);
          select(consumer, originFile, full);
          packageQueue.push(consumer);
        }
      } else {
        const directory = packageQueue.shift();
        if (seenPackages.has(directory)) continue;
        seenPackages.add(directory);
        for (const file of graph.filesByOwner.get(directory) ?? []) {
          for (const edge of graph.crossImporters.get(file)?.values() ?? []) enqueueFile(edge.consumer, edge.importerFile);
          for (const edge of graph.testReadersByFile.get(file)?.values() ?? []) {
            note(edge.consumer);
            select(edge.consumer, originFile, full);
          }
        }
        for (const consumer of graph.packageConsumers.get(directory) ?? []) {
          note(consumer);
          select(consumer, originFile, full);
          packageQueue.push(consumer);
        }
      }
    }
    return covers;
  }

  for (const file of changed) {
    const name = rel(root, file);
    const shared = config.test(path.basename(file));
    const isTestFile = TEST_FILE.test(name);
    const deleted = !existsSync(file);
    const testFileDeleted = isTestFile && deleted;
    const full = shared || fullSuiteInputs.has(name) || (deleted && !isTestFile);
    if (!isTestFile && isI18nSemanticFile(name)) {
      select(i18nDirectory, file, true);
      const analysis = analyzeI18nChange({ root, file, relPath: name, graph, readBaseFile });
      for (const consumerFile of analysis.consumerFiles) select(owner(consumerFile), consumerFile, false);
      for (const directory of analysis.fullConsumerPackages) select(directory, file, true);
      for (const consumer of graph.packageConsumers.get(i18nDirectory) ?? []) {
        select(consumer, file, false);
        propagateGraph(file, false, { packageSeeds: [consumer] });
      }
      if (appImports.has('i18n') && !graph.consumedI18n.has(app)) select(app, file, false);
      continue;
    }
    const affected = new Set([owner(file)]);
    for (const { directory } of workspace.values()) {
      if (isWithin(directory, file) || (shared && path.dirname(file) === root)) affected.add(directory);
    }
    if (name.startsWith('soul-app/src/component-review/') && name.endsWith('.json')) {
      affected.add(path.join(root, 'unified-dashboard'));
    }
    if (name.startsWith('docs/cards/')) affected.add(path.join(root, 'orch-server-ts'));
    let covered = isWithin(app, file) || (isWithin(scripts, file) && name.endsWith('.mjs'));
    for (const directory of standaloneTests.keys()) {
      if (name.startsWith(directory + '/')) {
        covered = true;
        if (!testFileDeleted) select(path.join(root, directory), file, true);
      }
    }
    // Visual checks are run separately with their browser harness.
    covered ||= name.startsWith('scripts/visual-check/');
    for (const directory of affected) {
      if (packages.includes(directory) || testable.has(directory)) covered = true;
      if (!testFileDeleted) select(directory, file, full);
      if (path.dirname(directory) === path.join(root, 'packages') && appImports.has(path.basename(directory))) {
        covered = true;
        if (!isTestFile && !(directory === i18nDirectory && graph.consumedI18n.has(app))) select(app, file, full);
      }
    }
    if (!isTestFile) {
      const parent = owner(file);
      const extraSeeds = [...affected].filter((directory) => directory !== parent);
      const propagated = propagateGraph(file, full, {
        fileSeeds: [{ directory: parent, seedFile: file }],
        packageSeeds: extraSeeds,
      });
      covered = covered || propagated;
    }
    if (!covered && sourceFile.test(name) && !matches.some(match => match.file === file)) {
      throw new InputError('No test owner for changed source: ' + name);
    }
    if (!testFileDeleted) {
      if (isWithin(app, file) || (shared && path.dirname(file) === root)) select(app, file, full);
      if (isWithin(scripts, file) && name.endsWith('.mjs')) select(scripts, file, true);
    }
  }
  for (const { directory, testFile, file } of matches) {
    if (postgres.excludePostgres && isPostgresTestFile(testFile)) deferred.add(testFile);
    else if (excludeDockerOnly && isDockerOnlyPostgresTestFile(testFile)) deferredDockerOnly.add(testFile);
    else {
      const matchedIsTestFile = TEST_FILE.test(rel(root, file));
      select(directory, testFile, (!existsSync(file) && !matchedIsTestFile) || config.test(path.basename(file)));
    }
  }

  const runs = [];
  const workers = ['--minWorkers=1', '--maxWorkers=2'];
  for (const { directory, manifest } of workspace.values()) {
    const selection = selected.get(directory);
    if (!selection) continue;
    if (packages.includes(directory)) {
      const args = selection.full ? ['run', ...workers] :
        ['related', '--run', '--passWithNoTests', ...workers, ...selection.files];
      runs.push({ directory, command: ['node', 'node_modules/vitest/vitest.mjs', ...args] });
    } else if (manifest.scripts?.test) {
      runs.push({ directory, command: ['corepack', 'pnpm', 'test'] });
    }
  }
  if (selected.has(app)) {
    const { files, full } = selected.get(app);
    const args = full ? ['--maxWorkers=2'] : ['--findRelatedTests', '--maxWorkers=2', '--passWithNoTests'];
    if (!full) {
      // Index workspace dependencies while keeping test discovery inside the app.
      if (appRoots.size) {
        args.push('--roots', app, ...appRoots, '--testMatch',
          '<rootDir>/**/__tests__/**/*.[jt]s?(x)',
          '<rootDir>/**/?(*.)+(spec|test).[jt]s?(x)', '--');
      }
      args.push(...files);
    }
    runs.push({ directory: app, command: ['node', appJest, '--bail', ...args] });
  }
  for (const [name, pattern] of standaloneTests) {
    const directory = path.join(root, name);
    if (selected.has(directory) && existsSync(directory)) {
      // Match the installer unit-test CI command. Its PostgreSQL integration
      // tests run in a separate job with database setup.
      const cwd = name === 'install' ? root : directory;
      const target = name === 'install' ? 'install/' + pattern : pattern;
      const targets = name === 'install' && process.platform === 'win32'
        ? globSync(target, { cwd, exclude: ['install/tests/install_umask.test.mjs'] }).sort()
        : [target];
      if (targets.length) runs.push({ directory, cwd, command: ['node', '--test', '--test-concurrency=2', ...targets] });
    }
  }
  if (selected.has(scripts)) {
    const tests = testFilesUnder(scripts).filter(file => file.endsWith('.test.mjs') &&
      (path.dirname(file) === scripts || path.dirname(file) === path.join(scripts, 'tests') ||
       changed.some(source => path.dirname(source) === path.dirname(file)))).sort();
    if (tests.length) runs.push({ directory: scripts, cwd: root, command: ['node', '--test', '--test-concurrency=2', ...tests] });
  }
  return { changed, matches, postgres, deferred: [...deferred].sort(), deferredDockerOnly: [...deferredDockerOnly].sort(), runs };
}

function printPlan(root, { changed, matches, postgres, deferred, deferredDockerOnly, runs }) {
  if (changed.length === 0) console.log('바뀐 파일이 없다');
  for (const file of changed) console.log(`changed ${rel(root, file)}`);
  for (const { testFile, file } of matches) console.log(`reads ${rel(root, testFile)} <- ${rel(root, file)}`);
  console.log(`postgres excludePostgres=${postgres.excludePostgres} backendAvailable=${postgres.backendAvailable}`);
  if (postgres.excludePostgres) {
    console.log('postgres 시험은 이 노드에 시험 DB가 없어 CI에서만 돈다' + (deferred.length > 0 ? ':' : ''));
    for (const file of deferred) console.log(`  ${rel(root, file)}`);
  }
  if (deferredDockerOnly.length > 0) {
    console.log('Docker 전용 postgres 시험은 이 노드에 Docker가 없어 CI에서만 돈다:');
    for (const file of deferredDockerOnly) console.log(`  ${rel(root, file)}`);
  }
  for (const { directory, command } of runs) {
    console.log(`package ${rel(root, directory)}: ${command.join(' ')}`);
  }
}

function runAll(root, { changed, runs }, strictMissingDeps) {
  const uninstalled = new Set();
  for (const { directory } of runs) {
    const name = rel(root, directory);
    let missing = false;
    if (name === 'soul-app') {
      missing = !existsSync(path.join(directory, appJest));
    } else if (name === cardRenderer) {
      const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
      const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
      missing = Object.keys(dependencies).some(dependency =>
        !existsSync(path.join(directory, 'node_modules', dependency, 'package.json')));
    }
    if (!missing) continue;
    const install = 'Run npm --prefix ' + name + ' ci --include=dev from the repository root.';
    if (strictMissingDeps || changed.some(file => isWithin(directory, file))) {
      throw new InputError(name + ' dependencies are missing. ' + install);
    }
    uninstalled.add(directory);
    console.log(name + ' tests deferred (dependencies are uninstalled). ' + install);
  }
  const results = [];
  for (const { directory, cwd = directory, command: [program, ...args] } of runs) {
    if (uninstalled.has(directory)) continue;
    console.log(`\n== ${rel(root, directory)} ==`);
    const options = { cwd, stdio: 'inherit' };
    const result = program === 'corepack'
      ? runWorkspaceScript('test', options)
      : spawnSync(process.execPath, args, options);
    if (result.error) console.error(result.error.message);
    results.push({ name: rel(root, directory), code: result.status ?? 1 });
  }
  console.log('\n패키지별 결과');
  for (const { name, code } of results) console.log(`  ${name}: ${code}`);
  return results.every(({ code }) => code === 0) ? 0 : 1;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = repositoryRoot();
  if (options.files) {
    printAffected(root, options.files);
    return 0;
  }
  const result = plan(root, options.base);
  printPlan(root, result);
  if (options.list || result.changed.length === 0) return 0;
  return runAll(root, result, options.strictMissingDeps);
}

try {
  process.exitCode = main();
} catch (error) {
  if (!(error instanceof InputError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
