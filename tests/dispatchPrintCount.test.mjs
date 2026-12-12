import test from 'node:test'
import assert from 'node:assert/strict'
import { printCounts } from '../src/lib/dispatchPrintCount.js'

const labels = (id, n) => Array.from({ length: n }, (_, i) => ({ batch_id: id, seq: i + 1, status: 'ready' }))

test('30 Nov: the screen says 78, the database and the labels say 79', () => {
  const b = printCounts({ id: 'g1', code: 'B1', label_count: 78, order_count: 78 }, { label_count: 79, order_count: 79 }, labels('g1', 79))
  assert.equal(b.label_count, 79); assert.equal(b.order_count, 79); assert.equal(b.code, 'B1')
})

test('the fresh read failed: the highest label number still wins', () => {
  assert.equal(printCounts({ id: 'g1', label_count: 78, order_count: 78 }, undefined, labels('g1', 79)).label_count, 79)
})

test('nothing changed: the totals are untouched', () => {
  const b = printCounts({ id: 'g1', label_count: 12, order_count: 11 }, { label_count: 12, order_count: 11 }, labels('g1', 12))
  assert.deepEqual([b.label_count, b.order_count], [12, 11])
})

test('a cancelled label keeps its number, and other groups are ignored', () => {
  const all = [...labels('g1', 5).map(l => (l.seq === 5 ? { ...l, status: 'cancelled' } : l)), ...labels('g2', 40)]
  assert.equal(printCounts({ id: 'g1', label_count: 5, order_count: 5 }, null, all).label_count, 5)
})

test('never lower than the screen, and safe with no figures at all', () => {
  assert.equal(printCounts({ id: 'g1', label_count: 9, order_count: 9 }, { label_count: 8, order_count: 8 }, labels('g1', 8)).label_count, 9)
  assert.deepEqual(printCounts({ id: 'g1' }, null, []), { id: 'g1', label_count: 0, order_count: 0 })
})
