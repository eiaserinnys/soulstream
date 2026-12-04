import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'node:test';

const checker = fileURLToPath(new URL('./check-doc-refs.mjs', import.meta.url));
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function run(files) {
  const root = mkdtempSync(join(tmpdir(), 'doc-refs-'));
  roots.push(root);
  const all = {
    'scripts/doc-refs.config.json': JSON.stringify({ include: ['docs/**/*.md'], exclude: [], allowedPaths: ['app/dist/**'] }),
    'app/package.json': JSON.stringify({ name: 'app', scripts: { build: 'true', 'check:quick': 'true' } }),
    'app/src/main.ts': '',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  for (const args of [['init', '--quiet'], ['add', '--all', '--force']]) {
    assert.equal(spawnSync('git', args, { cwd: root }).status, 0);
  }
  return spawnSync(process.execPath, [checker], { cwd: root, encoding: 'utf8' });
}

test('실제 설정은 패키지 문서를 검사하고 공개 자산과 node_modules를 제외한다', () => {
  const result = run({
    'scripts/doc-refs.config.json': readFileSync(new URL('./doc-refs.config.json', import.meta.url), 'utf8'),
    'packages/x/README.md': '`packages/x/missing.ts`\n',
    'packages/x/node_modules/dep/README.md': '`packages/x/missing.ts`\n',
    'unified-dashboard/public/test.md': '`packages/x/missing.ts`\n',
  });
  violates(result, 'packages/x/README\\.md:1', 'missing-path');
  assert.match(result.stdout, /packages\/x\/missing\.ts/);
  assert.equal(result.stdout.trim().split('\n').length, 1, result.stdout);
});

function violates(result, location, rule) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`^${location}: ${rule}: `, 'm'));
}

test('없는 백틱 경로는 파일과 줄을 찍고 실패한다', () => {
  violates(run({ 'docs/a.md': '# A\n\nSee `app/src/missing.ts`.\n' }), 'docs/a\\.md:3', 'missing-path');
});

test('있는 경로와 허용 목록 경로는 통과한다', () => {
  const result = run({
    'docs/a.md': '`app/src/main.ts`, `app/src/`, `app/src/main.ts:main`, `app/dist/main.js`\n',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout, '');
});

test('줄 번호 표기는 두 꼴 모두 위반이다', () => {
  const result = run({ 'docs/a.md': '`main` (L12–20)\n`foo.ts:12`\n' });
  violates(result, 'docs/a\\.md:1', 'line-number');
  violates(result, 'docs/a\\.md:2', 'line-number');
});

test('없는 파일을 가리키는 상대 md 링크는 위반이다', () => {
  const result = run({
    'docs/a.md': '[ok](b.md#top) [web](https://example.com/x.md) [here](#top)\n[bad](./gone.md)\n',
    'docs/b.md': '# B\n',
  });
  violates(result, 'docs/a\\.md:2', 'missing-link');
  assert.equal(result.stdout.trim().split('\n').length, 1, result.stdout);
});

test('package.json에 없는 run 스크립트만 위반이다', () => {
  const result = run({
    'docs/a.md': [
      '`corepack pnpm -C app run check:quick`',
      '`npm --prefix app run build`',
      '```bash',
      'pnpm --dir app build',
      'pnpm --dir app run gone',
      '```',
      '',
    ].join('\n'),
  });
  violates(result, 'docs/a\\.md:5', 'missing-script');
  assert.equal(result.stdout.trim().split('\n').length, 1, result.stdout);
});
