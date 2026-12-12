// v2.119.0 — one of our Product SKUs that HELM uses for a different product: the order is held at upload and says so.
// The database decides which SKUs clash (helm_code_mismatches, HELM's list read from HELM every hour); the upload
// applies it to slip codes that are our own SKUs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkOrders, planUpload, helmProductClash, helmClashText, helmClashMap, normRef } from '../src/lib/dispatch.js'

const own = (code, name, stamp) => ({ code, status: 'own', items: [{ code, name, stamp: stamp || name.toUpperCase(), qty: 1 }] })
const info = (list) => new Map(list.map(i => [normRef(i.code), i]))

// As it was on 3 and 4 Dec 2026: HELM's Clear glue code was the SKU of the Washable glue in the portal
const clashes = helmClashMap([{ code: 'SCOLA-PVAGLUE-500ML', helm_name: 'Scola Clear PVA Glue 500ml', portal_name: 'Scola Washable PVA Glue 500ml', product_id: 'p1', source: 'helm' }])
const codeInfo = info([own('SCOLA-PVAGLUE-500ML', 'Scola Washable PVA Glue 500ml'), own('PYREX-JUG-GLASS-500ML', 'Pyrex Glass Measuring Jug 500ml'),
  { code: 'CLEAR-CRAFT-GLUE-1LITRE', status: 'verified', items: [{ code: 'SCOLA-PVAGLUE-1L', name: 'Scola Clear PVA Glue 1L', qty: 1 }] }])

const order = (items, extra = {}) => ({ slip: { pageIndex: 0, helmOrder: 'OR-AAAA1111', channelRef: '204-1111111-1111111', slipId: 'SH-TEST1234', customer: 'JO BLOGGS', postcode: 'AB1 2CD', items, ...extra },
  labels: [{ pageIndex: 1, carrier: 'Evri', service: 'Next Day', tracking: 'H-08AN-A-000000862-4', postcode: 'AB1 2CD', customer: 'JO BLOGGS', refs: ['SH-TEST1234'], stamp: {} }] })
const clashOf = (o, opts = { codeInfo, helmClashes: clashes }) => checkOrders([o], [], opts)[0].problems.filter(p => p.code === 'helm-product')

test('the glue of 3 Dec: a Clear glue order whose code is the Washable product here is held, and says which two products', () => {
  const p = clashOf(order([{ code: 'SCOLA-PVAGLUE-500ML', name: 'scola Clear Glue 500ml', qty: 1 }]))
  assert.equal(p.length, 1)
  assert.equal(p[0].level, 'hold')
  assert.equal(p[0].text, 'HELM has SCOLA-PVAGLUE-500ML as "Scola Clear PVA Glue 500ml" but the portal has that code as "Scola Washable PVA Glue 500ml" — check which product this order is before it goes out')
  assert.deepEqual(p[0].clash, { code: 'SCOLA-PVAGLUE-500ML', helm: 'Scola Clear PVA Glue 500ml', ours: 'Scola Washable PVA Glue 500ml' })
})

test('a SKU that is not on the list goes through: nothing is held', () => {
  assert.deepEqual(clashOf(order([{ code: 'PYREX-JUG-GLASS-500ML', name: 'Pyrex jug', qty: 2 }])), [])
  assert.equal(helmProductClash('PYREX-JUG-GLASS-500ML', codeInfo, clashes), null)
  assert.equal(helmProductClash('', codeInfo, clashes), null)
})

test('only a code that is one of our own SKUs is held: a code a person verified was already checked', () => {
  // even if such a code were somehow on the list, a person's link stands
  const odd = helmClashMap([{ code: 'CLEAR-CRAFT-GLUE-1LITRE', helm_name: 'Scola Craft PVA Kids Glue, 1 Litre', portal_name: 'Scola Clear PVA Glue 1L' }])
  assert.equal(helmProductClash('CLEAR-CRAFT-GLUE-1LITRE', codeInfo, odd), null)
  assert.equal(helmProductClash('NOT-KNOWN-HERE', codeInfo, helmClashMap([{ code: 'NOT-KNOWN-HERE', helm_name: 'A', portal_name: 'B' }])), null)
})

test('the list from the database becomes the lookup, whatever the capitals or dashes of the code', () => {
  const m = helmClashMap([{ code: '151-DEHUMID-WARDROBE-180G', helm_name: '151 Wardrobe Dehumidifier 180g', portal_name: '151 Wardrobe Dehumidifier 180g 3 Pack' }, null, { helm_name: 'no code' }])
  assert.equal(m.size, 1)
  const i = info([own('151-DEHUMID-WARDROBE-180G', '151 Wardrobe Dehumidifier 180g 3 Pack')])
  assert.equal(helmClashText(helmProductClash('151 dehumid wardrobe 180g', i, m)),
    'HELM has 151 dehumid wardrobe 180g as "151 Wardrobe Dehumidifier 180g" but the portal has that code as "151 Wardrobe Dehumidifier 180g 3 Pack" — check which product this order is before it goes out')
  assert.equal(helmClashMap(null).size, 0); assert.equal(helmClashMap(undefined).size, 0)
})

test('one warning a code, however many lines; a parcel a person chose the contents of is not asked', () => {
  const twice = order([{ code: 'SCOLA-PVAGLUE-500ML', name: 'a', qty: 1 }, { code: 'scola-pvaglue-500ml', name: 'b', qty: 2 }, { code: 'PYREX-JUG-GLASS-500ML', name: 'c', qty: 1 }])
  assert.equal(clashOf(twice).length, 1)
  assert.deepEqual(clashOf(order([{ code: 'SCOLA-PVAGLUE-500ML', name: 'a', qty: 1 }], { manual: true })), [])
})

test('the list could not be loaded, or is empty: the upload is exactly as it was', () => {
  const o = order([{ code: 'SCOLA-PVAGLUE-500ML', name: 'scola Clear Glue 500ml', qty: 1 }])
  const shape = (r) => r.map(x => x.problems.map(p => [p.level, p.code, p.text]))
  const before = shape(checkOrders([o], [], { codeInfo }))
  assert.deepEqual(shape(checkOrders([o], [], { codeInfo, helmClashes: null })), before)
  assert.deepEqual(shape(checkOrders([o], [], { codeInfo, helmClashes: new Map() })), before)
  // and with the list, the ONLY difference is the one new hold
  assert.deepEqual(shape(checkOrders([o], [], { codeInfo, helmClashes: clashes })).map(ps => ps.filter(p => p[1] !== 'helm-product')), before)
  assert.equal(before.flat().some(p => p[1] === 'helm-product'), false)
})

test('through the whole upload plan: the order waits for a person instead of saving by itself', () => {
  const o = order([{ code: 'SCOLA-PVAGLUE-500ML', name: 'scola Clear Glue 500ml', qty: 1 }])
  const without = planUpload([o], [], { codeInfo })
  const withIt = planUpload([o], [], { codeInfo, helmClashes: clashes })
  const holds = (plan) => plan.checked.flatMap(x => x.problems).filter(p => p.level === 'hold').map(p => p.code)
  assert.deepEqual(holds(without), [])
  assert.deepEqual(holds(withIt), ['helm-product'])
  assert.equal(without.needsYou, 0)                    // nothing to decide: it would have saved by itself
  assert.equal(withIt.needsYou, 1)                     // now a person has to look
})
