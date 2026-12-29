import test from 'node:test'
import assert from 'node:assert/strict'
import { scan, regressions } from './audit-n-plus-one.mjs'

test('query loops and broad subscriptions, including duplicate additions', () => {
  const hits = scan('x.ts', 'for(const id of ids) await sql`select 1`; ids.map(async id => repo.find(id)); useBoardStore()')
  assert.deepEqual(hits.map(h => h.key.split('|')[1]), ['loop','loop','store'])
  assert.deepEqual(regressions([...hits, hits[0]], hits.map(h => h.key)), [hits[0]])
})
test('selectors, fixed queries and cached profile promises', () => {
  assert.deepEqual(scan('x.ts', `
    useBoardStore(s => s.cards); await repo.list()
    for (const item of items) {
      let pending = profilesByNode.get(item.nodeId)
      if (!pending) {
        pending = options.board.listAgentProfiles(item.nodeId)
        profilesByNode.set(item.nodeId, pending)
      }
      await pending
    }`), [])
})

test('transaction tags and SQL helper calls inside loops', () => {
  const hits = scan('x.ts', [
    'for (const id of ids) await tx`SELECT 1`',
    'ids.map(async id => await transaction<Row[]>`SELECT 2`)',
    'while (queue.length) await localSessionDefaults(sql, queue.shift())',
    'for (const row of rows) await appendSessionDeliveryAttempt(transaction as SqlClient, row)',
    'await transaction`SELECT 3`',
  ].join(';'))
  assert.equal(regressions(hits, []).length, 4)
})
