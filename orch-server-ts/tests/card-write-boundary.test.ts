import { expect, it } from 'vitest';
import { cardDecisionMachine } from '../src/cards/state/card_decision_machine.js';
import { decideCardTransition } from '../src/cards/state/card_decision.js';
import { decodeCardDecision } from '../src/cards/state/card_decision_decoder.js';
import { remainingCardEvidence } from '../src/cards/state/card_remaining_evidence.js';
import { rowToStateValue, stateValueToColumns } from '../src/cards/state/card_state_value.js';
import { CARD_CONTENT_COLUMNS, CARD_DECISION_COLUMNS, CARD_DECISION_SPREAD_KEYS, CARD_STATE_COLUMNS } from '../src/cards/state/card_columns.js';
import { patchCardContentTx } from '../src/cards/control_plane/card_patch.js';
import type { CardRow, FolderActorParams, RepositorySql } from '../src/cards/control_plane/card_types.js';

const sql = {} as RepositorySql;
const card = { id: 'card', status: 'todo', outcome: null, assignee_session_id: null, archived: false } as Pick<CardRow, 'id' | 'status' | 'outcome' | 'assignee_session_id' | 'archived'>;
const actor: FolderActorParams = { actorKind: 'system', actorSessionId: null };

it('refuses state columns in a content write at type level', () => {
  const never = () => {
    // @ts-expect-error status belongs to the decision, not to a content write
    void patchCardContentTx(sql, card, { status: 'done' }, actor, null);
    void patchCardContentTx(sql, card, { brief: 'ok' }, actor, null);
  };
  expect(never).toBeTypeOf('function');
});

it('refuses state columns in a content write at run time', async () => {
  for (const key of CARD_STATE_COLUMNS) {
    const fields: Record<string, unknown> = { brief: 'ok', [key]: 'x' };
    await expect(patchCardContentTx(sql, card, fields as never, actor, null), key).rejects.toThrow(key);
  }
  const unknown: Record<string, unknown> = { not_a_column: 1 };
  await expect(patchCardContentTx(sql, card, unknown as never, actor, null)).rejects.toThrow('not_a_column');
});

const humanActor = { kind: 'user', sessionId: null, userId: 'user' };
const bindings = (card: Record<string, unknown>, command: Record<string, unknown>, control: Record<string, unknown>) => ({
  card, command, actor: { kind: 'user', sessionId: null, userId: 'user' }, now: new Date(), eventId: null, values: { 'command.control': control },
});
it('refuses caller spread keys outside the closed lists', () => {
  const row = { id: 'card', status: 'todo', assignee_kind: null, archived: false, blocked_kind: null, wake_at: null, limit_resume_session_id: null };
  const command = { type: 'PATCH_CARD_CONTROL' } as const;
  const decision = decideCardTransition(row, [], remainingCardEvidence({ loaded: [] }), command, humanActor, Date.now());
  expect(decision.kind).toBe('apply');
  expect(() => decodeCardDecision(decision, bindings(row, command, { status: 'done' }))).toThrow('status');
  expect(() => decodeCardDecision(decision, bindings(row, command, { title: 'ok', node_id: null }))).not.toThrow();
  for (const key of CARD_DECISION_SPREAD_KEYS.control) expect(() => decodeCardDecision(decision, bindings(row, command, { [key]: null })), key).not.toThrow();
});

it('keeps every column the decision machine can write inside the decision column list',() => {
  const values = { card: {}, command: {}, actor: { kind: 'agent', sessionId: null, userId: null }, now: new Date(), eventId: null };
  const next = rowToStateValue({ status: 'todo', assignee_kind: null, archived: false }, []);
  const written = new Set<string>();
  const visit = (node: typeof cardDecisionMachine.root) => {
    for (const transitions of Object.values(node.on)) for (const t of transitions) {
      const decision = { kind: 'apply' as const, next, actions: t.actions as never };
      for (const write of decodeCardDecision(decision, values)) if (write.kind === 'card') for (const key of Object.keys(write.fields)) written.add(key);
    }
    Object.values(node.states).forEach(visit);
  };
  visit(cardDecisionMachine.root);
  expect(written.size).toBeGreaterThan(10);
  expect([...written].filter(key => !(CARD_DECISION_COLUMNS as readonly string[]).includes(key))).toEqual([]);
  for (const key of [...CARD_DECISION_SPREAD_KEYS.control, ...CARD_DECISION_SPREAD_KEYS.assignment])
    expect(CARD_DECISION_COLUMNS as readonly string[], key).toContain(key);
  for (const key of CARD_CONTENT_COLUMNS) expect(CARD_STATE_COLUMNS as readonly string[]).not.toContain(key);
});

it('releases a deleted session reservation for every card shape the limit constraint allows', () => {
  for (const limitResumeAt of [null, '2030-01-01T00:00:00.000Z']) for (const blockedDetail of [null, '사용량 한도']) for (const items of [[], [{ id: 1, text: 'x', status: 'open' }]]) {
    const row = { id: 'card', status: 'blocked', blocked_kind: 'limit', blocked_detail: blockedDetail, assignee_kind: 'session', assignee_session_id: 's1', limit_resume_session_id: 's1', limit_resume_at: limitResumeAt,
      archived: false, wake_at: null, waiting_for: null, items, now: null };
    const command = { type: 'RELEASE_RESERVATION' } as const;
    const decision = decideCardTransition(row, [], remainingCardEvidence({ loaded: [] }), command, { kind: 'system', sessionId: null, userId: null }, Date.now());
    expect(decision.kind).toBe('apply');
    const marker = { text: 'released' };
    const writes = decodeCardDecision(decision, { card: row, command, actor: { kind: 'system', sessionId: null, userId: null }, now: new Date(), eventId: null, lazy: { 'formatted.replacement': () => marker } });
    const card = writes.filter(write => write.kind === 'card');
    expect(card).toHaveLength(1);
    expect(card[0]!.fields).toEqual({ limit_resume_session_id: null, limit_resume_at: null, now: marker });
    const before = stateValueToColumns(rowToStateValue(row, [])), after = stateValueToColumns(decision.next);
    expect([after.status, after.blocked_kind]).toEqual([before.status, before.blocked_kind]);
    expect(decision.next.reservation).toBe('none');
  }
});
