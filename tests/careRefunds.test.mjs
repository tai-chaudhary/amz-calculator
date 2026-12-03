import test from 'node:test'
import assert from 'node:assert/strict'
import { approveRefund, approveProblem } from '../src/lib/careRefunds.js'

const now = '2026-12-03T16:20:00.000Z', today = '2026-12-03'

test('approving a refund marks it refunded in the same step', () => {
  const { patch, what } = approveRefund({ r: { kind: 'full', amount: 18.2 }, paid: '18.20', on: today, by: 'operations', now, today })
  assert.deepEqual(patch, { status: 'paid', decided_by: 'operations', decided_at: now, decision_note: null, paid_amount: 18.2, paid_at: now, paid_by: 'operations', marketplace_ref: null })
  assert.equal(what, 'Approved — refunded £18.20')
})

test('refunded on an earlier day, with a reference and a note', () => {
  const { patch, what } = approveRefund({ r: { kind: 'partial' }, paid: 0.914, on: '2026-12-01', mref: ' AMZ-123 ', note: ' goodwill ', by: 'Taimoor', now, today })
  assert.equal(patch.paid_amount, 0.91); assert.equal(patch.paid_at, '2026-12-01T12:00:00.000Z'); assert.equal(patch.decided_at, now)
  assert.equal(patch.marketplace_ref, 'AMZ-123'); assert.equal(patch.decision_note, 'goodwill')
  assert.equal(what, 'Approved — refunded £0.91 on 1 Dec (AMZ-123) — goodwill')
})

test('a request to give no refund is approved at nothing', () => {
  const { patch, what } = approveRefund({ r: { kind: 'none' }, paid: '', on: today, by: 'Taimoor', now, today })
  assert.equal(patch.status, 'paid'); assert.equal(patch.paid_amount, 0); assert.equal(what, 'Approved — no refund')
})

test('what stops an approval', () => {
  assert.equal(approveProblem({ kind: 'full', paid: '', on: today, today }), 'Enter the amount refunded')
  assert.equal(approveProblem({ kind: 'full', paid: 0, on: today, today }), 'Enter the amount refunded')
  assert.equal(approveProblem({ kind: 'full', paid: 9.9, on: '', today }), 'Choose the day it was refunded')
  assert.equal(approveProblem({ kind: 'full', paid: 9.9, on: '2026-12-04', today }), 'The refund day cannot be after today')
  assert.equal(approveProblem({ kind: 'full', paid: 9.9, on: today, today }), null)
  assert.equal(approveProblem({ kind: 'none', paid: '', on: today, today }), null)
})
