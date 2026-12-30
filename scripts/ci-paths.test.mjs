import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { createRequire } from 'node:module';
import { lanes } from './ci-paths.mjs';

const all = { dashboard: true, postgres: true };
test('shared, transitive and uncertain inputs run every lane', () => {
  for (const file of ['package.json', 'tsconfig.json', 'pnpm-lock.yaml', '.github/workflows/soul-app.yml',
    'packages/wire-schema/src/index.ts', 'scripts/ci-paths.mjs', 'docs/cards/card-state.md']) {
    assert.deepEqual(lanes([['M', file]]), all, file);
  }
  assert.deepEqual(lanes([]), all);
  assert.deepEqual(lanes([['D', 'docs/cards/generated/chart.md']]), all);
  assert.deepEqual(lanes([['D', 'unified-dashboard/client/a.ts'], ['A', 'unified-dashboard/client/b.ts']]), all);
});
test('dashboard consumes app review JSON and skips only unrelated PG', () => {
  assert.deepEqual(lanes([['M', 'soul-app/src/component-review/dialogue-metadata.json']]),
    { dashboard: true, postgres: false });
  assert.deepEqual(lanes([['M', 'orch-server-ts/src/example.ts']]), { dashboard: false, postgres: true });
  assert.deepEqual(lanes([['M', 'unified-dashboard/client/a.ts'], ['M', 'orch-server-ts/src/example.ts']]), all);
});


const { parse } = createRequire(new URL('../soul-server-ts/package.json', import.meta.url))('yaml');
const workflows = ['workspace-validation', 'soul-server-ts', 'soul-app'].map(name =>
  parse(readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8')));

test('PR triggers reach the filter and statechart validation', () => {
  for (const workflow of workflows) {
    const paths = workflow.on.pull_request.paths;
    for (const file of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'tsconfig.json', '.github/workflows/example.yml']) {
      assert.ok(paths.some(pattern => matchesGlob(file, pattern)), file);
    }
    assert.deepEqual(workflow.on.push.branches, ['main']);
    assert.equal(workflow.on.merge_group, undefined);
  }
  const [workspace] = workflows;
  for (const file of ['soul-app/src/component-review/dialogue-metadata.json', 'docs/cards/generated/chart.md']) {
    assert.ok(workspace.on.pull_request.paths.some(pattern => matchesGlob(file, pattern)), file);
  }
  assert.ok(workspace.jobs['workspace-validation'].steps.some(step => step.run === 'node scripts/check-state-machines.mjs'));
  assert.ok(workspace.jobs['workspace-tests'].strategy.matrix.include.some(row => row.package === 'orch-server-ts'));
});
