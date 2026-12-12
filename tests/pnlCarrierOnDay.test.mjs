// v2.118.0 — a listing moved to another carrier: orders with no label are estimated on the carrier the listing was on
// at the time (carrierHistory, kept by the database from migration 153), not the one it has been moved to since.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPnl, listingOn } from '../src/lib/pnl.js'
import { calcProduct } from '../src/lib/calc.js'
import { setCarrierSurcharges, setSurchargeDay } from '../src/lib/surcharges.js'

const near = (a, b, d = 0.005) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`)
const peak = { id: 's1', carrierId: 'dpd', name: 'Peak surcharge', amount: 0.3, from: '2026-12-01', to: '2027-01-04' }
const settings = {
  carriers: {
    dhl: { name: 'DHL', maxWeight: 30, services: { nextday: true }, multi: { rule: 'subsequent', rate: 3 }, helmServices: [{ name: 'DHL Parcel UK Parcel', service: 'nextday' }],
      categories: [{ id: 'n', name: 'Next Day', maxKg: 30, rates: { nextday: 4.59 } }] },
    dpd: { name: 'DPD', maxWeight: 30, services: { nextday: true }, multi: { rule: 'all', rate: 3.5 }, helmServices: [{ name: 'DPD Domestic Parcel Next Day', service: 'nextday' }],
      categories: [{ id: 'd', name: 'Next Day Parcel', maxKg: 30, rates: { nextday: 5.1 } }] },
  },
  packaging: [{ id: 'xl', name: 'XL', cost: 1.24 }],
  carrierSurcharges: [peak],
}
const stockItems = [{ id: 'salt', name: 'Salt', data: { costPrice: '3.17', weightKg: '25' } }]
const base = { components: [{ stockItemId: 'salt', qty: 1 }], useComponents: true, sellPrice: '16.90', serviceLevel: 'nextday', packagingId: 'xl' }
const onDhl = { id: 'L', name: 'Salt', data: { ...base, carrierId: 'dhl', carrierCatId: 'n' } }
// Moved to DPD on 7 Dec: the database kept what it was on up to the day before
const moved = { id: 'L', name: 'Salt', data: { ...base, carrierId: 'dpd', carrierCatId: 'd', carrierHistory: [{ to: '2026-12-06', carrierId: 'dhl', carrierCatId: 'n', serviceLevel: 'nextday' }] } }
const sale = (ref, day, qty = 1) => ({ kind: 'sale', sale_date: day, channel: 'Amazon', order_ref: ref, listing_id: 'L', qty, gross: 16.9 * qty, vat: 2.82 * qty, fees: -2.6 * qty })
const run = (listing, lines, parcels = {}) => buildPnl({ lines, parcels, savedById: new Map([['L', listing]]), stockItems, settings })

test('moving a listing to DPD leaves past orders with no label on DHL, to the penny', () => {
  const lines = [sale('A', '2026-10-14'), sale('B', '2026-11-30'), sale('C', '2026-12-06'), sale('D', '2026-10-20', 2)]
  const before = run(onDhl, lines), after = run(moved, lines)
  assert.deepEqual(after.map(l => [l.shipping, l.surcharge, l.shipCarrier, l.packaging]), before.map(l => [l.shipping, l.surcharge, l.shipCarrier, l.packaging]))
  near(after[0].shipping, 4.59); assert.equal(after[0].shipCarrier, 'Estimated, no label yet (DHL)')
  near(after[3].shipping, 9.18)
})

test('orders from the day it moved are estimated on DPD, with the peak surcharge while it runs', () => {
  const o = run(moved, [sale('E', '2026-12-07'), sale('F', '2027-01-04'), sale('G', '2027-01-05')])
  near(o[0].shipping, 5.4); near(o[0].surcharge, 0.3); assert.equal(o[0].shipCarrier, 'Estimated, no label yet (DPD)')
  near(o[1].shipping, 5.4)                           // 4 Jan: the last day of the surcharge
  near(o[2].shipping, 5.1); near(o[2].surcharge, 0)  // 5 Jan: over
})

test('a real label always decides, whatever the listing says', () => {
  // sent by DHL on 8 Dec though the listing is on DPD; sent by DPD on 5 Dec though the listing was on DHL
  const o = run(moved, [sale('H', '2026-12-08'), sale('I', '2026-12-05')], { H: ['DHL Parcel UK Parcel'], I: ['DPD Domestic Parcel Next Day'] })
  near(o[0].shipping, 4.59); assert.equal(o[0].shipCarrier, 'DHL')
  near(o[1].shipping, 5.4); assert.equal(o[1].shipCarrier, 'DPD'); near(o[1].surcharge, 0.3)
})

test('listingOn: the carrier of the day, through more than one move', () => {
  const twice = { id: 'L', data: { ...base, carrierId: 'dpd', carrierCatId: 'd', carrierHistory: [{ to: '2026-12-06', carrierId: 'dhl', carrierCatId: 'n', serviceLevel: 'nextday' }, { to: '2026-09-30', carrierId: 'evri', carrierCatId: 'b', serviceLevel: 'standard' }] } }
  assert.equal(listingOn(twice, '2026-09-30').data.carrierId, 'evri'); assert.equal(listingOn(twice, '2026-09-30').data.serviceLevel, 'standard')
  assert.equal(listingOn(twice, '2026-10-01').data.carrierId, 'dhl')
  assert.equal(listingOn(twice, '2026-12-06').data.carrierId, 'dhl')
  assert.equal(listingOn(twice, '2026-12-07'), twice)                                   // the listing itself, untouched
  assert.equal(listingOn(onDhl, '2026-10-01'), onDhl)                                   // no history: as it is
  assert.equal(listingOn(null, '2026-10-01'), null)
  assert.equal(listingOn({ id: 'x', data: { ...base, carrierHistory: 'nonsense' } }, '2026-10-01').data.carrierHistory, 'nonsense')
})

test('the Calculator: a DPD listing shows and costs the 30p while the surcharge runs, and not after', () => {
  setCarrierSurcharges([peak])
  setSurchargeDay('2026-12-07')
  let r = calcProduct(moved.data, settings.carriers, settings.packaging, stockItems)
  near(r.shippingCost, 5.4); near(r.shippingSurcharge, 0.3)
  const two = calcProduct({ ...moved.data, parcelSplit: true, numParcels: 2, components: [{ stockItemId: 'salt', qty: 2 }] }, settings.carriers, settings.packaging, stockItems)
  near(two.shippingCost, 7.6); near(two.shippingSurcharge, 0.6)                          // two parcels: 2 x £3.50, and 30p on each
  setSurchargeDay('2027-01-05')
  r = calcProduct(moved.data, settings.carriers, settings.packaging, stockItems)
  near(r.shippingCost, 5.1); near(r.shippingSurcharge, 0)
  setSurchargeDay('2026-11-30')
  near(calcProduct(moved.data, settings.carriers, settings.packaging, stockItems).shippingCost, 5.1)   // before 1 Dec
  setSurchargeDay(null); setCarrierSurcharges([])
})
