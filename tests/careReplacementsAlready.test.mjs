import test from 'node:test'
import assert from 'node:assert/strict'
import { alreadyLines, candidateWhy, sameOrderRefs } from '../src/lib/careReplacements.js'

const fmt = (iso) => String(iso).slice(0, 10)
// Order 203-…342 on 2 Dec 2026: RP-0017 already sent (1 Dec); RP-0013, asked first, still waiting
const found = {
  requests: [
    { id: 'a', ref: 'RP-0013', status: 'requested', requested_by: 'Jignesh', requested_at: '2026-11-30T10:13:00Z' },
    { id: 'b', ref: 'RP-0017', status: 'approved', decided_at: '2026-12-01T14:07:00Z' },
  ],
  labels: [{ id: 'l1', request_id: 'b', request_ref: 'RP-0017', code: 'B16', status: 'dispatched', created_at: '2026-12-01T14:08:00Z', dispatched_at: '2026-12-01T19:50:00Z' }],
}

test('approving the older request: told the order already had a replacement sent', () => {
  const lines = alreadyLines(found, 'a', fmt)
  assert.deepEqual(lines.map(l => l.text), ['RP-0017: label in batch B16, uploaded 2026-12-01, dispatched 2026-12-01'])
  assert.equal(lines[0].sent, true)
})

test('logging a new request: told about both the waiting one and the sent one', () => {
  assert.deepEqual(alreadyLines(found, null, fmt).map(l => l.text), [
    'RP-0013: waiting for approval, asked by Jignesh on 2026-11-30',
    'RP-0017: label in batch B16, uploaded 2026-12-01, dispatched 2026-12-01'])
})

test('a request\'s own label is never a warning against itself; nothing else on the order means no lines', () => {
  assert.deepEqual(alreadyLines({ requests: [found.requests[1]], labels: found.labels }, 'b', fmt), [])
  assert.deepEqual(alreadyLines({ requests: [], labels: [] }, null, fmt), [])
  assert.deepEqual(alreadyLines(null), [])
})

test('approved with no label yet, a label not yet dispatched, and a replacement with no request behind it', () => {
  const f = { requests: [{ id: 'c', ref: 'RP-0030', status: 'approved', decided_at: '2026-12-03T09:00:00Z' }, { id: 'd', ref: 'RP-0031', status: 'approved' }],
    labels: [{ id: 'l2', request_id: 'd', code: 'B4', status: 'ready', created_at: '2026-12-03T10:00:00Z' }, { id: 'l3', request_id: null, code: 'B6', status: 'dispatched', created_at: '2026-11-12T10:00:00Z', dispatched_at: '2026-11-12T18:00:00Z' }] }
  assert.deepEqual(alreadyLines(f, null, fmt).map(l => l.text), [
    'RP-0030: approved on 2026-12-03, no label yet',
    'RP-0031: label in batch B4, uploaded 2026-12-03, not yet dispatched',
    'A replacement label in batch B6, uploaded 2026-11-12, dispatched 2026-11-12'])
})

test('why a label looks like the request\'s, and the same-order flag on the list', () => {
  assert.deepEqual(candidateWhy({ same_postcode: true, same_customer: true, same_product: true }), ['Same postcode', 'Same customer', 'Same product'])
  assert.deepEqual(candidateWhy({ named: true, same_product: false }), ['Named after this request'])
  const list = [{ id: 1, ref: 'RP-0013', order_ref: 'X', status: 'approved' }, { id: 2, ref: 'RP-0017', order_ref: 'X', status: 'approved' }, { id: 3, ref: 'RP-0007', order_ref: 'X', status: 'declined' }, { id: 4, ref: 'RP-0020', order_ref: 'Y', status: 'approved' }]
  assert.deepEqual(sameOrderRefs(list[0], list), ['RP-0017'])
  assert.deepEqual(sameOrderRefs(list[3], list), [])
})
