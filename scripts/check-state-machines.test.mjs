import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkStateMachines } from './check-state-machines.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS widgets (
    id          TEXT PRIMARY KEY,
    state       TEXT NOT NULL DEFAULT 'a' CHECK (state IN ('a', 'b')),
    last_status INTEGER,
    state_blob  JSONB,
    created_at  TIMESTAMPTZ
);

CREATE OR REPLACE FUNCTION widget_touch(
    p_status TEXT,
    p_review_state TEXT
) RETURNS TABLE (
    status TEXT,
    review_state TEXT
) AS $$
DECLARE
    v_widget_state TEXT;
BEGIN
    RETURN QUERY SELECT p_status, p_review_state;
END;
$$ LANGUAGE plpgsql;
`;

const WRITER = {
  path: 'svc/src/widgets/widget_repository.ts',
  text: "export const mark = (sql) => sql`UPDATE widgets SET state = 'b' WHERE id = ${1}`;\nexport const add = (sql) => sql`INSERT INTO widgets (id) VALUES (${1})`;\n",
};
const MACHINE = {
  path: 'svc/src/widgets/state/widget_machine.ts',
  text: 'export const widgetMachine = setup({}).createMachine({ id: "widget" });\n',
};
const VALUES = {
  'svc/src/widgets/types.ts': "export const WIDGET_STATES = ['a', 'b'] as const;\nexport type WidgetPhase = | 'x' | 'y';\n",
};

function baseRegistry() {
  return [
    { id: 'widget-machine', kind: 'xstate', store: MACHINE.path },
    {
      id: 'widgets-state',
      kind: 'sql',
      store: 'pg:widgets.state',
      values: 'svc/src/widgets/types.ts#WIDGET_STATES',
      writers: ['svc/src/widgets/**'],
      guard: 'svc/tests/widget_inventory.test.ts',
    },
  ];
}

function run({ registry = baseRegistry(), schemaSql = SCHEMA, srcFiles = [WRITER, MACHINE], valueFiles = VALUES } = {}) {
  return checkStateMachines({
    registry: { machines: registry },
    schemaSql,
    srcFiles,
    valueFiles,
    exists: (path) => path === 'svc/tests/widget_inventory.test.ts',
  });
}

function caught(violations, rule, needle) {
  assert.ok(
    violations.some((item) => item.startsWith(`${rule}: `) && item.includes(needle)),
    `${rule} ${needle} 위반이 없다: ${JSON.stringify(violations)}`,
  );
}

test('기준 픽스처는 위반이 없다', () => {
  assert.deepEqual(run(), []);
});

test('함수 인자, RETURNS TABLE 칸, 함수 변수, TEXT 아닌 칸은 잡지 않는다', () => {
  assert.deepEqual(run(), []);
  const extra = SCHEMA + '\nCREATE TABLE gadgets (\n    id TEXT PRIMARY KEY,\n    last_status INTEGER,\n    state JSONB NOT NULL,\n    armed_state BOOLEAN\n);\n';
  assert.deepEqual(run({ schemaSql: extra }), []);
});

test('미등록 상태 칸을 잡는다', () => {
  const schemaSql = SCHEMA + '\nCREATE TABLE gadgets (\n    id TEXT PRIMARY KEY,\n    phase TEXT NOT NULL\n);\n';
  caught(run({ schemaSql }), 'unregistered', 'pg:gadgets.phase');
});

test('ALTER TABLE ADD COLUMN으로 들어온 미등록 칸을 잡는다', () => {
  const schemaSql = SCHEMA + '\nALTER TABLE widgets ADD COLUMN IF NOT EXISTS review_state TEXT NOT NULL DEFAULT \'x\';\n';
  caught(run({ schemaSql }), 'unregistered', 'pg:widgets.review_state');
});

test('등록부에만 있는 칸을 잡는다', () => {
  const registry = [...baseRegistry(), { id: 'ghost', kind: 'value', store: 'pg:widgets.ghost_state', note: '없는 칸' }];
  caught(run({ registry }), 'registry-only', 'pg:widgets.ghost_state');
});

test('CHECK에 값이 하나 더 있으면 잡는다', () => {
  const schemaSql = SCHEMA.replace("('a', 'b')", "('a', 'b', 'c')");
  caught(run({ schemaSql }), 'values-mismatch', 'pg:widgets.state');
});

test('표 CONSTRAINT와 ADD CONSTRAINT 꼴의 CHECK도 값 대조에 읽힌다', () => {
  const table = SCHEMA.replace(" CHECK (state IN ('a', 'b'))", '').replace(
    'created_at  TIMESTAMPTZ',
    "created_at  TIMESTAMPTZ,\n    CONSTRAINT widgets_state_check CHECK (\n        state IN ('a', 'b', 'c')\n    )",
  );
  caught(run({ schemaSql: table }), 'values-mismatch', 'pg:widgets.state');
  const added = SCHEMA + "\nALTER TABLE widgets\n    ADD CONSTRAINT widgets_state_check2 CHECK (state IN ('a', 'z'));\n";
  caught(run({ schemaSql: added }), 'values-mismatch', 'pg:widgets.state');
});

test('writers 밖의 UPDATE를 잡는다', () => {
  const stray = { path: 'svc/src/other/stray.ts', text: "sql`UPDATE widgets SET state = 'a' WHERE id = 1`" };
  caught(run({ srcFiles: [WRITER, MACHINE, stray] }), 'writer-outside', 'svc/src/other/stray.ts');
});

test('writers 밖의 INSERT를 잡는다', () => {
  const stray = { path: 'svc/src/other/stray.ts', text: "sql`INSERT INTO widgets (id, state) VALUES (1, 'a')`" };
  caught(run({ srcFiles: [WRITER, MACHINE, stray] }), 'writer-outside', 'svc/src/other/stray.ts');
});

test('writers 밖의 동적 SET을 잡는다', () => {
  const stray = { path: 'svc/src/other/stray.ts', text: 'await sql`UPDATE widgets SET ${sql(patch)} WHERE id = 1`' };
  caught(run({ srcFiles: [WRITER, MACHINE, stray] }), 'writer-outside', 'svc/src/other/stray.ts');
});

test('상태 칸을 건드리지 않는 UPDATE와 읽기는 잡지 않는다', () => {
  const other = {
    path: 'svc/src/other/reader.ts',
    text: "sql`UPDATE widgets SET created_at = now() WHERE state = 'a'`; sql`SELECT state FROM widgets`",
  };
  assert.deepEqual(run({ srcFiles: [WRITER, MACHINE, other] }), []);
});

test('미등록 createMachine 파일을 잡는다', () => {
  const stray = { path: 'svc/src/other/loose_machine.ts', text: 'export const m = createMachine({});\nexport const n = setup({}).createMachine({});\n' };
  caught(run({ srcFiles: [WRITER, MACHINE, stray] }), 'unregistered', 'svc/src/other/loose_machine.ts');
});

test('note 없는 value 항목을 잡는다', () => {
  const registry = [...baseRegistry(), { id: 'widgets-extra', kind: 'value', store: 'pg:widgets.state_blob_text' }];
  const schemaSql = SCHEMA + '\nALTER TABLE widgets ADD COLUMN state_blob_text TEXT;\n';
  caught(run({ registry, schemaSql }), 'value-note', 'widgets-extra');
});

test('없는 guard 경로를 잡는다', () => {
  const registry = baseRegistry();
  registry[1].guard = 'svc/tests/missing.test.ts';
  caught(run({ registry }), 'guard-missing', 'svc/tests/missing.test.ts');
});

test('값 목록 원천을 읽지 못하면 잡는다', () => {
  const registry = baseRegistry();
  registry[1].values = 'svc/src/widgets/types.ts#NO_SUCH_LIST';
  caught(run({ registry }), 'values-source', 'NO_SUCH_LIST');
});

test('글자 유니온 타입을 값 목록으로 읽는다', () => {
  const schemaSql = SCHEMA.replace("('a', 'b')", "('x', 'y')");
  const registry = baseRegistry();
  registry[1].values = 'svc/src/widgets/types.ts#WidgetPhase';
  assert.deepEqual(run({ registry, schemaSql }), []);
});
