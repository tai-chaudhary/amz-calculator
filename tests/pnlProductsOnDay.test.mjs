// v2.120.0 — a listing whose products were changed: orders up to the day of the change are still weighed (and so put in
// their postage band) by what the listing was made of then (productsHistory, kept by the database from migration 157).
// The case: two Amazon "jug set" listings held as 3 × 1L jugs and sent that way, corrected on 8 Dec 2026 to one jug of
// each size. Made-up prices and weights.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPnl, listingMadeOn, listingOn } from '../src/lib/pnl.js'

const near = (a, b, d = 0.005) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`)
const settings = {
  carriers: {
    evri: { name: 'Evri', maxWeight: 15, services: { nextday: true }, helmServices: [{ name: 'Evri Next Day', service: 'nextday' }],
      categories: [{ id: 'u2', name: 'Under 2KG', maxKg: 2, rates: { nextday: 2.07 } }, { id: 'o2', name: '2KG-15KG', maxKg: 15, rates: { nextday: 2.7 } }] },
  },
  packaging: [{ id: 'glass', name: 'Large Glass Item', cost: 0.5 }],
}
const stockItems = [
  { id: 'j250', name: 'Jug 250ml', data: { costPrice: '3.55', weightKg: '0.27' } },
  { id: 'j500', name: 'Jug 500ml', data: { costPrice: '3.40', weightKg: '0.52' } },
  { id: 'j1l', name: 'Jug 1L', data: { costPrice: '4.56', weightKg: '0.82' } },
]
const base = { useComponents: true, sellPrice: '28.95', serviceLevel: 'nextday', carrierId: 'evri', packagingId: 'glass' }
const three = [{ stockItemId: 'j1l', qty: 3 }]
const set = [{ stockItemId: 'j250', qty: 1 }, { stockItemId: 'j500', qty: 1 }, { stockItemId: 'j1l', qty: 1 }]
const asThree = { id: 'L', name: 'Jug 1L - Pack of 3', data: { ...base, carrierCatId: 'o2', bundleQty: '3', components: three } }
const asSet = { id: 'L', name: 'Jug Set', data: { ...base, carrierCatId: 'o2', bundleQty: '1', components: set, productsHistory: [{ to: '2026-12-08', components: three, bundleQty: '3' }] } }
const asSetNoHistory = { id: 'L', name: 'Jug Set', data: { ...asSet.data, productsHistory: undefined } }
const sale = (ref, day, more = {}) => ({ kind: 'sale', sale_date: day, channel: 'Amazon', order_ref: ref, listing_id: 'L', qty: 1, gross: 28.95, vat: 4.83, fees: -4.43, ...more })
const run = (listing, lines, parcels = {}) => buildPnl({ lines, parcels, savedById: new Map([['L', listing]]), stockItems, settings })
const labels = (...refs) => Object.fromEntries(refs.map(r => [r, ['Evri Next Day']]))

test('orders sent before the change keep their weight and postage band, to the penny', () => {
  const lines = [sale('A', '2026-12-01', { cogs_real: 13.53 }), sale('B', '2026-12-07', { cogs_real: 13.53 }), sale('C', '2026-12-08', { cogs_real: 13.53 })]
  const before = run(asThree, lines, labels('A', 'B', 'C')), after = run(asSet, lines, labels('A', 'B', 'C'))
  const pick = (o) => o.map(l => [l.kg, l.shipping, l.shipFrom, l.packaging, l.cogs, l.cogsFrom])
  assert.deepEqual(pick(after), pick(before))
  near(after[0].kg, 2.46); near(after[0].shipping, 2.7); assert.equal(after[0].shipFrom, 'labels'); near(after[0].cogs, 13.53)
})

test('without the history the same orders would drop a postage band — which is what the history prevents', () => {
  const o = run(asSetNoHistory, [sale('A', '2026-12-01', { cogs_real: 13.53 })], labels('A'))
  near(o[0].kg, 1.61); near(o[0].shipping, 2.07)
})

test('orders from the day after are weighed as the set', () => {
  const o = run(asSet, [sale('D', '2026-12-09'), sale('E', '2027-01-15')], labels('D', 'E'))
  near(o[0].kg, 1.61); near(o[0].shipping, 2.07); near(o[1].shipping, 2.07)
  near(o[0].cogs, 3.55 + 3.40 + 4.56)   // not costed by the costing yet: today's cost of one of each
})

test('an earlier order the costing has not reached is costed by the products of the time', () => {
  const o = run(asSet, [sale('F', '2026-12-05')], labels('F'))
  near(o[0].cogs, 3 * 4.56); near(o[0].kg, 2.46)
})

test('an earlier order with no label is estimated on the listing as it was made then', () => {
  // no label: one parcel in the band the listing holds (2KG-15KG) — the same before and after the change
  const before = run(asThree, [sale('G', '2026-12-02')]), after = run(asSet, [sale('G', '2026-12-02')])
  assert.deepEqual([after[0].shipping, after[0].shipFrom, after[0].packaging], [before[0].shipping, before[0].shipFrom, before[0].packaging])
  assert.equal(after[0].shipFrom, 'estimated')
})

test('listingMadeOn: the products of the day, through more than one change, and alongside a carrier change', () => {
  const twice = { id: 'L', data: { ...base, components: set, bundleQty: '1',
    productsHistory: [{ to: '2026-12-08', components: three, bundleQty: '3' }, { to: '2026-10-31', components: [{ stockItemId: 'j500', qty: 2 }], bundleQty: '2', packagingId: 'small' }],
    carrierHistory: [{ to: '2026-11-30', carrierId: 'dhl', carrierCatId: 'n', serviceLevel: 'nextday' }] } }
  assert.equal(listingMadeOn(twice, '2026-10-31').data.components[0].stockItemId, 'j500')
  assert.equal(listingMadeOn(twice, '2026-10-31').data.packagingId, 'small')        // the packaging of the time, when the entry holds it
  assert.equal(listingMadeOn(twice, '2026-11-01').data.components[0].qty, 3)
  assert.equal(listingMadeOn(twice, '2026-11-01').data.packagingId, 'glass')        // not in the entry: the listing's own
  assert.equal(listingMadeOn(twice, '2026-12-08').data.bundleQty, '3')
  assert.equal(listingMadeOn(twice, '2026-12-09'), twice)                            // the listing itself, untouched
  // both histories apply together, and each is marked so the two are worked out apart
  const both = listingOn(listingMadeOn(twice, '2026-11-15'), '2026-11-15')
  assert.equal(both.data.carrierId, 'dhl'); assert.equal(both.data.components[0].qty, 3); assert.equal(both.made, '2026-12-08'); assert.equal(both.was, '2026-11-30')
  assert.equal(listingMadeOn(asThree, '2026-12-01'), asThree)                        // no history: as it is
  assert.equal(listingMadeOn(null, '2026-12-01'), null)
  assert.equal(listingMadeOn({ id: 'x', data: { ...base, components: set, productsHistory: 'nonsense' } }, '2026-12-01').data.components, set)
  assert.equal(listingMadeOn({ id: 'x', data: { ...base, components: set, productsHistory: [{ to: '2026-12-08' }] } }, '2026-12-01').data.components, set)   // an entry with no products is ignored
})
