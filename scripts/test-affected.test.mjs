import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'node:test';

const script = fileURLToPath(new URL('./test-affected.mjs', import.meta.url));
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function readerTest(literal) {
  return `import { readFileSync } from 'node:fs';\nreadFileSync(new URL(${literal}, import.meta.url));\n`;
}

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'test-affected-'));
  roots.push(root);
  const write = (path, contents = '') => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  };
  const git = (...args) => {
    const result = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-m', message);
  };
  const list = (...args) => spawnSync(process.execPath, [script, '--list', ...args], { cwd: root, encoding: 'utf8' });
  const files = (...args) => spawnSync(process.execPath, [script, '--files', ...args], { cwd: root, encoding: 'utf8' });

  git('init', '-b', 'main');
  write('pnpm-workspace.yaml', "packages:\n  - 'pkg-a'\n  - 'libs/*'\n");
  const vitestPackage = (name) => JSON.stringify({ name, devDependencies: { vitest: '^2.1.9' } });
  write('pkg-a/package.json', vitestPackage('pkg-a'));
  write('libs/pkg-b/package.json', JSON.stringify({ ...JSON.parse(vitestPackage('pkg-b')), dependencies: { 'pkg-a': 'workspace:*' } }));
  write('libs/plain/package.json', JSON.stringify({ name: 'plain' }));
  write('pkg-a/src/a.ts');
  write('pkg-a/src/sub/b.ts');
  write('pkg-a/src/old.ts');
  write('pkg-a/tests/file.test.ts', readerTest('"../src/a.ts"'));
  write('pkg-a/tests/folder.test.ts', readerTest('"../src/"'));
  write('libs/pkg-b/tests/root.test.ts', readerTest('"../../../"'));
  write('libs/pkg-b/tests/one-below-root.test.ts', readerTest('"../../"'));
  commit('initial');
  write('pkg-a/src/old.ts', '// before the merge-base\n');
  commit('before merge-base');
  git('checkout', '-b', 'feature');
  git('checkout', 'main');
  write('pkg-a/src/main-only.ts');
  commit('main moved on');
  git('checkout', 'feature');
  return { root, write, git, commit, list, files };
}

function readsOf(stdout) {
  return stdout.split('\n').filter((line) => line.startsWith('reads ')).map((line) => line.slice('reads '.length));
}

function changedOf(stdout) {
  return stdout.split('\n').filter((line) => line.startsWith('changed ')).map((line) => line.slice('changed '.length));
}

test('원본을 파일로 읽는 시험은 그 원본을 고치면 대조 결과에 나오고 저장소 뿌리를 읽는 시험은 나오지 않는다', () => {
  const repo = repository();
  repo.write('pkg-a/src/a.ts', '// edited\n');
  repo.write('pkg-a/src/sub/b.ts', '// edited\n');
  const result = repo.list('--base', 'main');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(readsOf(result.stdout).sort(), [
    'pkg-a/tests/file.test.ts <- pkg-a/src/a.ts',
    'pkg-a/tests/folder.test.ts <- pkg-a/src/a.ts',
    'pkg-a/tests/folder.test.ts <- pkg-a/src/sub/b.ts',
  ]);
  assert.doesNotMatch(result.stdout, /root\.test\.ts|one-below-root\.test\.ts/);
});

test('바뀐 파일은 base와의 merge-base부터 커밋, 수정, 미추적 파일을 모두 센다', () => {
  const repo = repository();
  repo.write('pkg-a/src/committed.ts');
  repo.commit('feature commit');
  repo.write('pkg-a/src/a.ts', '// uncommitted edit\n');
  repo.write('pkg-a/src/untracked.ts');
  const result = repo.list('--base', 'main');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(changedOf(result.stdout).sort(), [
    'pkg-a/src/a.ts',
    'pkg-a/src/committed.ts',
    'pkg-a/src/untracked.ts',
  ]);
});

test('vitest가 있는 패키지만 돌릴 명령에 오른다', () => {
  const repo = repository();
  repo.write('pkg-a/src/a.ts', '// edited\n');
  const result = repo.list('--base', 'main');
  assert.match(result.stdout, /^package pkg-a: .*vitest\.mjs related --run --passWithNoTests/m);
  assert.match(result.stdout, /^package libs\/pkg-b: /m);
  assert.doesNotMatch(result.stdout, /libs\/plain/);
});

test('바뀐 파일이 없으면 돌릴 명령이 없고 0으로 끝난다', () => {
  const repo = repository();
  const result = spawnSync(process.execPath, [script, '--base', 'main'], { cwd: repo.root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /바뀐 파일이 없다/);
});

test('없는 base는 입력 오류로 2로 끝난다', () => {
  const repo = repository();
  const result = repo.list('--base', 'no-such-ref');
  assert.equal(result.status, 2, result.stdout + result.stderr);
});

test('파일 목록은 직접 import만 찾고 전이 import는 제외한다', () => {
  const repo = repository();
  repo.write('pkg-a/src/bridge.ts', "import './a.js';\n");
  repo.write('pkg-a/tests/direct.test.ts', "import { a } from '../src/a.js';\n");
  repo.write('pkg-a/tests/transitive.test.ts', "import '../src/bridge.js';\n");
  repo.git('add', '-A');
  const result = repo.files('pkg-a/src/a.ts');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^affected\tpkg-a\/tests\/direct\.test\.ts\timport\tpkg-a\/src\/a\.ts$/m);
  assert.doesNotMatch(result.stdout, /transitive\.test\.ts/);
});

test('workspace 패키지의 하위 export를 직접 import한 시험을 찾는다', () => {
  const repo = repository();
  repo.write('libs/plain/package.json', JSON.stringify({ name: '@x/pkg', exports: { './sub': './src/sub.ts' } }));
  repo.write('libs/plain/src/sub.ts');
  repo.write('pkg-a/tests/workspace.test.ts', "import { sub } from '@x/pkg/sub';\n");
  repo.git('add', '-A');
  const result = repo.files('libs/plain/src/sub.ts');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^affected\tpkg-a\/tests\/workspace\.test\.ts\timport\tlibs\/plain\/src\/sub\.ts$/m);
});

test('끝 쉼표가 있는 여러 줄 URL을 파일 목록과 기존 목록에서 찾는다', () => {
  const repo = repository();
  repo.write('pkg-a/tests/multiline.test.ts', 'readFileSync(new URL(\n  "../src/a.ts",\n  import.meta.url,\n));\n');
  repo.git('add', '-A');
  repo.write('pkg-a/src/a.ts', '// edited\n');
  const files = repo.files('pkg-a/src/a.ts');
  assert.equal(files.status, 0, files.stdout + files.stderr);
  assert.match(files.stdout, /^affected\tpkg-a\/tests\/multiline\.test\.ts\treads\tpkg-a\/src\/a\.ts$/m);
  const list = repo.list('--base', 'main');
  assert.equal(list.status, 0, list.stdout + list.stderr);
  assert.ok(readsOf(list.stdout).includes('pkg-a/tests/multiline.test.ts <- pkg-a/src/a.ts'));
});

function workspace() {
  const repo = repository();
  repo.write('pnpm-workspace.yaml', "packages:\n  - 'pkg-a'\n  - 'libs/*'\n  - 'orch-server-ts'\n  - 'unified-dashboard'\n  - 'packages/*'\n");
  for (const name of ['orch-server-ts', 'unified-dashboard', 'packages/chat-ui']) {
    const dependencies = name === 'unified-dashboard' ? { 'pkg-b': 'workspace:*' } : {};
    repo.write(name + '/package.json', JSON.stringify({ name, dependencies, devDependencies: { vitest: '*' } }));
  }
  repo.write('docs/cards/generated/chart.json');
  repo.write('scripts/example.test.mjs');
  repo.commit('workspace');
  return { ...repo, plan() {
    const result = repo.list('--base', 'HEAD');
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  } };
}

test('an edit reaches transitive consumers only', () => {
  const repo = workspace();
  repo.write('pkg-a/src/a.ts', 'changed');
  const plan = repo.plan();
  assert.match(plan, /package unified-dashboard:/);
  assert.doesNotMatch(plan, /package orch-server-ts:|package soul-app:/);
});

test('component JSON selects dashboard and Jest', () => {
  const repo = workspace();
  repo.write('soul-app/src/component-review/dialogue-metadata.json');
  const plan = repo.plan();
  assert.match(plan, /package unified-dashboard:/);
  assert.match(plan, /node node_modules\/jest\/bin\/jest\.js/);
});

test('deleted card data runs the full orchestrator suite', () => {
  const repo = workspace();
  repo.git('rm', 'docs/cards/generated/chart.json');
  assert.match(repo.plan(), /package orch-server-ts: .*vitest\.mjs run /);
});

for (const file of ['soul-app/src/app.ts', 'packages/chat-ui/src/button.ts']) {
  test(file + ' selects related Jest tests', () => {
    const repo = workspace();
    repo.write(file);
    const plan = repo.plan();
    assert.match(plan, /node node_modules\/jest\/bin\/jest\.js --bail --findRelatedTests --maxWorkers=2 --passWithNoTests/);
    assert.doesNotMatch(plan, /package unified-dashboard:/);
  });
}

test('script edit runs Node tests only', () => {
  const repo = workspace();
  repo.write('scripts/example.mjs');
  const plan = repo.plan();
  assert.match(plan, /node --test .*example.test.mjs/);
  assert.doesNotMatch(plan, /vitest\.mjs related/);
});

test('shared lock change runs full suites', () => {
  const repo = workspace();
  repo.write('pnpm-lock.yaml');
  const plan = repo.plan();
  assert.match(plan, /package pkg-a: .*vitest\.mjs run /);
  assert.doesNotMatch(plan, /passWithNoTests|findRelatedTests/);
});

test('renamed file forces full suites for consumers', () => {
  const repo = workspace();
  repo.git('mv', 'pkg-a/src/a.ts', 'pkg-a/src/new.ts');
  assert.match(repo.plan(), /package unified-dashboard: .*vitest\.mjs run /);
});

test('renamed test file runs only the renamed test in its own package', () => {
  const repo = workspace();
  repo.git('mv', 'pkg-a/tests/file.test.ts', 'pkg-a/tests/renamed.test.ts');
  const plan = repo.plan();
  const line = plan.split('\n').find((entry) => entry.startsWith('package pkg-a:'));
  assert.ok(line);
  assert.match(line, /vitest\.mjs related --run --passWithNoTests/);
  assert.ok(line.endsWith('/pkg-a/tests/renamed.test.ts'));
  assert.doesNotMatch(plan, /vitest\.mjs run/);
  assert.doesNotMatch(plan, /package libs\/pkg-b:|package unified-dashboard:/);
});

test('deleted test file plans no package runs', () => {
  const repo = workspace();
  repo.git('rm', 'pkg-a/tests/file.test.ts');
  const plan = repo.plan();
  assert.doesNotMatch(plan, /^package /m);
  assert.doesNotMatch(plan, /vitest\.mjs run/);
});

test('app shared package test rename and delete do not select app Jest', () => {
  const repo = workspace();
  repo.write('packages/chat-ui/tests/button.test.ts');
  repo.commit('chat-ui test');
  repo.git('mv', 'packages/chat-ui/tests/button.test.ts', 'packages/chat-ui/tests/renamed.test.ts');
  const renamed = repo.plan();
  const line = renamed.split('\n').find((entry) => entry.startsWith('package packages/chat-ui:'));
  assert.ok(line);
  assert.match(line, /vitest\.mjs related --run --passWithNoTests/);
  assert.ok(line.endsWith('/packages/chat-ui/tests/renamed.test.ts'));
  assert.doesNotMatch(renamed, /package soul-app:|\/jest\.js/);
  assert.doesNotMatch(renamed, /vitest\.mjs run/);

  repo.commit('rename chat-ui test');
  repo.git('rm', 'packages/chat-ui/tests/renamed.test.ts');
  const deleted = repo.plan();
  assert.doesNotMatch(deleted, /package soul-app:|\/jest\.js/);
  assert.doesNotMatch(deleted, /package packages\/chat-ui:/);
  assert.doesNotMatch(deleted, /vitest\.mjs run/);
});

test('deleted test file runs only the reader test that reads its folder', () => {
  const repo = workspace();
  repo.write('pkg-a/tests/reader.test.ts', readerTest('"./"'));
  repo.commit('folder reader');
  repo.git('rm', 'pkg-a/tests/file.test.ts');
  const plan = repo.plan();
  const line = plan.split('\n').find((entry) => entry.startsWith('package pkg-a:'));
  assert.ok(line);
  assert.match(line, /vitest\.mjs related --run --passWithNoTests/);
  assert.ok(line.endsWith('/pkg-a/tests/reader.test.ts'));
  assert.doesNotMatch(plan, /vitest\.mjs run/);
  assert.doesNotMatch(plan, /package libs\/pkg-b:|package unified-dashboard:/);
});

test('deleted source file keeps full suite safety net for consumers', () => {
  const repo = workspace();
  repo.git('rm', 'pkg-a/src/a.ts');
  const plan = repo.plan();
  assert.match(plan, /^package pkg-a: .*vitest\.mjs run /m);
  assert.match(plan, /^package libs\/pkg-b: .*vitest\.mjs run /m);
  assert.match(plan, /^package unified-dashboard: .*vitest\.mjs run /m);
});

test('relative imports connect plugins and transitive workspace consumers', () => {
  const repo = workspace();
  repo.write('plugins/widget/src/data.ts');
  repo.write('libs/plain/src/index.ts', "export * from '../../../plugins/widget/src/data.js';");
  repo.write('pkg-a/src/consumer.ts', "import '../../libs/plain/src/index.js';");
  repo.commit('relative imports');
  repo.write('plugins/widget/src/data.ts', 'export const value = 1;');
  const plan = repo.plan();
  assert.match(plan, /package pkg-a:/);
  assert.match(plan, /package libs\/pkg-b:/);
  assert.doesNotMatch(plan, /package orch-server-ts:/);
});

test('unowned source cannot silently pass', () => {
  const repo = workspace();
  repo.write('outside/unknown.ts');
  const result = repo.list('--base', 'HEAD');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /outside\/unknown.ts/);
});

test('cross-package fixture imports select only their direct test reader', () => {
  const repo = workspace();
  repo.write('packages/chat-ui/tests/contract.test.ts', "import '../../../orch-server-ts/tests/fixture.json';");
  repo.write('orch-server-ts/tests/fixture.json', '{}');
  repo.write('orch-server-ts/src/server.ts');
  repo.commit('cross-package test fixture');

  repo.write('orch-server-ts/src/server.ts', '// edited');
  assert.match(repo.plan(), /package packages\/chat-ui: .*server\.ts/);
  assert.doesNotMatch(repo.plan(), /package soul-app:/);
  repo.git('restore', 'orch-server-ts/src/server.ts');

  repo.write('orch-server-ts/tests/fixture.json', '{"changed":true}');
  const plan = repo.plan();
  assert.match(plan, /package packages\/chat-ui: .*fixture\.json/);
  assert.doesNotMatch(plan, /package soul-app:/);
});

test('app Jest indexes all shared app packages and their workspace dependencies', () => {
  const repo = workspace();
  const shared = ['chat-ui', 'i18n', 'search-contract', 'soul-ui', 'wire-schema'];
  for (const name of shared) {
    const dependencies = name === 'wire-schema' ? { plain: 'workspace:*' } : {};
    repo.write('packages/' + name + '/package.json', JSON.stringify({ name, dependencies }));
    repo.write('packages/' + name + '/src/index.ts');
  }
  repo.commit('app workspace packages');
  for (const name of shared) {
    const file = 'packages/' + name + '/src/index.ts';
    repo.write(file, '// changed');
    const command = repo.plan().split('\n').find(line => line.startsWith('package soul-app:'));
    const roots = command.split('--roots ')[1].split(' --testMatch')[0].split(' ');
    for (const pkg of shared) assert.ok(roots.includes(join(repo.root, 'packages', pkg)));
    assert.ok(roots.includes(join(repo.root, 'libs/plain')));
    assert.ok(command.endsWith(join(repo.root, file)));
    repo.git('restore', file);
  }
});

test('standalone sources select their CI test suites and visual checks plan cleanly', () => {
  const repo = workspace();
  const suites = [
    ['install/lib/example.mjs', 'install'],
    ['portable-node/lib/example.mjs', 'portable-node'],
    ['.github/scripts/check-ci-paths.mjs', '.github/scripts'],
  ];
  for (const [file] of suites) repo.write(file);
  repo.write('scripts/visual-check/wallpaper_contrast.spec.mts');
  const plan = repo.plan();
  for (const [, directory] of suites) {
    assert.ok(plan.includes('package ' + directory + ': node --test'));
  }
  assert.doesNotMatch(plan, /package scripts\/visual-check:/);
});

for (const input of ['src/server.ts', 'test/groups.test.ts']) {
  test('plugin ' + input + ' selects the plugin suite', () => {
    const repo = workspace();
    repo.write('plugins/chatgpt-card-renderer/' + input);
    assert.match(repo.plan(), /^package plugins\/chatgpt-card-renderer: node --test .*test\/\*\.test\.ts/m);
  });
}

for (const input of ['app.json', 'eas.json', 'jest.setup.js', 'scripts/jest-chat-ui-resolver.cjs']) {
  test('app ' + input + ' selects full Jest', () => {
    const repo = workspace();
    repo.write('soul-app/' + input);
    assert.match(repo.plan(), /^package soul-app: .*jest\.js --bail --maxWorkers=2$/m);
  });
}

test('extension setup selects full Vitest', () => {
  const repo = workspace();
  repo.write('pnpm-workspace.yaml', "packages:\n  - 'chrome-extension'\n");
  repo.write('chrome-extension/package.json', '{"name":"chrome-extension","devDependencies":{"vitest":"*"}}');
  repo.commit('extension workspace');
  repo.write('chrome-extension/test/setup.ts');
  assert.match(repo.plan(), /^package chrome-extension: .*vitest\.mjs run /m);
});

test('Docker-only postgres readers are deferred without Docker when a test database URL is set', () => {
  const repo = workspace();
  repo.write('orch-server-ts/tests/p2.docker.postgres.test.ts', readerTest('"../../pkg-a/src/a.ts"'));
  repo.write('orch-server-ts/tests/p2.postgres.test.ts', readerTest('"../../pkg-a/src/a.ts"'));
  repo.commit('postgres readers');
  repo.write('pkg-a/src/a.ts', '// edited\n');
  const env = {
    ...process.env,
    TEST_DATABASE_URL: 'postgres://unused:unused@127.0.0.1:5432/unused',
    DOCKER_HOST: 'unix:///nonexistent/docker.sock',
  };
  delete env.CI;
  const result = spawnSync(process.execPath, [script, '--list', '--base', 'HEAD'], {
    cwd: repo.root, env, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^Docker 전용 postgres 시험은 이 노드에 Docker가 없어 CI에서만 돈다:$/m);
  assert.match(result.stdout, /^  orch-server-ts\/tests\/p2\.docker\.postgres\.test\.ts$/m);
  const command = result.stdout.split('\n').find((line) => line.startsWith('package orch-server-ts:'));
  assert.ok(command);
  assert.match(command, /p2\.postgres\.test\.ts$/);
  assert.doesNotMatch(command, /p2\.docker\.postgres\.test\.ts/);
});

test('missing app dependencies explain the separate install', () => {
  const repo = workspace();
  repo.write('soul-app/app.json', '{}');
  const result = spawnSync(process.execPath, [script, '--base', 'HEAD'], { cwd: repo.root, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /npm --prefix soul-app ci --include=dev/);
});

test('local wrapper sets the cache before Node starts and preserves overrides', async () => {
  const { compileCachePath } = await import('./local-command.mjs');
  assert.equal(compileCachePath('', tmpdir()), join(tmpdir(), 'soulstream-node-compile-cache'));
  const repo = workspace();
  const wrapper = fileURLToPath(new URL('./run-local.mjs', import.meta.url));
  repo.write('scripts/test-affected.mjs', 'console.log(JSON.stringify([process.env.NODE_COMPILE_CACHE, ...process.argv.slice(2)]));');
  for (const override of [undefined, '', join(repo.root, 'cache override')]) {
    const env = { ...process.env, HOME: '' };
    delete env.NODE_COMPILE_CACHE;
    if (override !== undefined) env.NODE_COMPILE_CACHE = override;
    const result = spawnSync(process.execPath, [wrapper, 'affected', '--base', 'a ref'], {
      cwd: repo.root, env, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [override ?? compileCachePath(process.platform === 'win32' ? homedir() : '', tmpdir()), '--base', 'a ref']);
  }
});

test('root and nested editor settings are ignored', () => {
  const repo = workspace();
  const ignore = fileURLToPath(new URL('../.gitignore', import.meta.url));
  const settings = ['.vscode/settings.json', 'soul-app/.vscode/settings.json'];
  assert.equal(repo.git('-c', 'core.excludesFile=' + ignore, 'check-ignore', ...settings).trim(),
    settings.join('\n'));
});

test('installer suite runs with the repository root as its working directory', () => {
  const repo = workspace();
  repo.write('install/tests/cwd.test.mjs', `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { test } from 'node:test';
    test('installer can open root-relative files', () => {
      assert.match(readFileSync('pnpm-workspace.yaml', 'utf8'), /^packages:/);
    });
  `);
  repo.commit('installer test fixture');
  repo.write('install/changed.mjs');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [script, '--base', 'HEAD'], { cwd: repo.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /installer can open root-relative files/);
});

test('Windows installer selection excludes the umask test', () => {
  const repo = workspace();
  repo.write('install/tests/install_umask.test.mjs');
  repo.write('install/tests/portable.test.mjs');
  repo.commit('installer tests');
  repo.write('install/changed.mjs');
  const windows = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})';
  const result = spawnSync(process.execPath, ['--import', windows, script, '--list', '--base', 'HEAD'], {
    cwd: repo.root, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^package install: .*portable\.test\.mjs$/m);
  assert.doesNotMatch(result.stdout, /install_umask\.test\.mjs/);
});

for (const [suite, source] of [
  ['plugins/chatgpt-card-renderer', 'unified-dashboard/src/helper.ts'],
  ['soul-app', 'packages/chat-ui/src/helper.ts'],
]) {
  test(suite + ' defers transitive missing dependencies and fails for direct or strict runs', () => {
    const repo = workspace();
    if (suite.startsWith('plugins/')) {
      repo.write(suite + '/package.json', '{"dependencies":{"react":"*"},"devDependencies":{"jsdom":"*"}}');
      repo.write(suite + '/src/server.ts', "import '../../../unified-dashboard/src/helper.js';");
    }
    repo.write('.gitignore', 'node_modules/\n');
    repo.write(source);
    repo.commit('consumer fixture');
    repo.write(source, '// edited');
    const ready = source.split('/src/')[0];
    repo.write(ready + '/node_modules/vitest/vitest.mjs', 'console.log("ready suite ran")');
    const run = (...args) => spawnSync(process.execPath, [script, '--base', 'HEAD', ...args], {
      cwd: repo.root, encoding: 'utf8',
    });
    const install = 'npm --prefix ' + suite + ' ci --include=dev';
    const deferred = run();
    assert.equal(deferred.status, 0, deferred.stdout + deferred.stderr);
    assert.ok(deferred.stdout.includes(suite + ' tests deferred (dependencies are uninstalled)'));
    assert.ok(deferred.stdout.includes(install));
    assert.match(deferred.stdout, /ready suite ran/);
    assert.ok(!deferred.stdout.includes('== ' + suite + ' =='));

    const assertMissing = result => {
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.ok(result.stderr.includes(install));
      assert.doesNotMatch(result.stdout, /ready suite ran/);
    };
    assertMissing(run('--strict-missing-deps'));
    repo.write(suite + '/changed.ts');
    assertMissing(run());
  });
}
