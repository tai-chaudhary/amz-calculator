// v2.120.0 — a listing's log: every change the database recorded (migration 157) shown field by field, the portal's own
// entries as sentences, the stamps from before the log existed, and no entry shown twice.
import test from 'node:test'
import assert from 'node:assert/strict'
import { listingLog, changesOf } from '../src/lib/listingLog.js'

const auto = (at, action, detail, by = 'Sam') => ({ at, action, detail, user_name: by, source: 'auto', entity_type: 'listing' })
const own = (at, action, detail = null, by = 'Sam') => ({ at, action, detail, user_name: by, source: null, entity_type: 'listing' })

test('a database entry is split into one change a field, each with what it was and what it became', () => {
  const c = changesOf(auto('2026-12-08T14:40:00Z', 'Products changed',
    'Products: 3 × Jug 1L → 1 × Jug 250ml + 1 × Jug 500ml + 1 × Jug 1L · Name: Jug 1L - Pack of 3 → Jug Set 250ml + 500ml + 1L · Pack size: 3 → 1'))
  assert.deepEqual(c, [
    { field: 'Products', from: '3 × Jug 1L', to: '1 × Jug 250ml + 1 × Jug 500ml + 1 × Jug 1L' },
    { field: 'Name', from: 'Jug 1L - Pack of 3', to: 'Jug Set 250ml + 500ml + 1L' },
    { field: 'Pack size', from: '3', to: '1' },
  ])
})

test('a value holding a colon or an arrow of its own is not cut in the wrong place', () => {
  assert.deepEqual(changesOf(auto('2026-12-08T14:40:00Z', 'Edited', 'Notes: Fee 15%: matched to family → Fee 15%: set of three')),
    [{ field: 'Notes', from: 'Fee 15%: matched to family', to: 'Fee 15%: set of three' }])
  assert.deepEqual(changesOf(auto('2026-12-08T14:40:00Z', 'Edited', 'Sell price: £28.95 → £29.95 · and 3 more')),
    [{ field: 'Sell price', from: '£28.95', to: '£29.95' }, { text: 'and 3 more' }])
})

test('the portal\'s own entries stay as sentences, and one with no detail has no lines', () => {
  assert.deepEqual(changesOf(own('2026-11-06T22:08:00Z', 'Listing SKU set', 'ABC-01 · FBM · Next Day')), [{ text: 'ABC-01 · FBM · Next Day' }])
  assert.deepEqual(changesOf(own('2026-11-25T23:41:00Z', 'Went live')), [])
})

test('newest first; an old-style "Edited" is dropped when the database logged the same save with its values', () => {
  const log = listingLog([
    own('2026-12-08T15:00:01Z', 'Edited', 'sellPrice, notes'),
    auto('2026-12-08T15:00:00Z', 'Edited', 'Sell price: £28.95 → £29.95 · Notes: blank → check'),
    own('2026-11-25T23:34:00Z', 'Edited', 'packagingId'),                 // before the database logged: kept
    auto('2026-12-08T14:10:00Z', 'Paused', null),
    own('2026-11-06T22:08:00Z', 'Listing SKU set', 'ABC-01 · FBM · Next Day', 'Listings clean-up'),
  ])
  assert.deepEqual(log.map(e => [e.action, e.auto]), [['Edited', true], ['Paused', true], ['Edited', false], ['Listing SKU set', false]])
  assert.equal(log[0].by, 'Sam'); assert.equal(log[0].changes.length, 2)
  assert.equal(log[3].by, 'Listings clean-up')
})

test('stamps from before the log existed are shown, but not twice', () => {
  const p = { createdAt: '2026-09-19T00:22:35Z', createdByName: null, liveAt: '2026-11-25T23:41:30Z', liveByName: 'Sam' }
  const log = listingLog([own('2026-11-25T23:41:37Z', 'Went live')], p, { id: 'L', created_at: '2026-09-19T00:22:35Z' })
  assert.deepEqual(log.map(e => [e.action, !!e.stamp]), [['Went live', false], ['Created', true]])
  assert.deepEqual(listingLog([], {}, null), [])
  assert.deepEqual(listingLog(null, null, null), [])
})
