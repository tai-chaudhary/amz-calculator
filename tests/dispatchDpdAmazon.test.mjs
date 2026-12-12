import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLabel, pageKind, pairPages, maybeDpdPicture, isDpdPicture, dpdTrackNumber, dpdCodeNumber, checkOrders, itemKey } from '../src/lib/dispatch.js'

// A DPD label bought on Amazon is a picture. These are the words text recognition gave for the label of 7 Dec 2026,
// part by part — mistakes and all — with a made-up name, address, postcode, phone and parcel number in their place.
function dpdRead(over = {}) {
  return {
    whole: 'Responsible Deer G02 Nett\n1 SAMPLE ROAD g| § 3gEE¢\npu ME HE\nABT 2CD dll 8 i:|E@\nUnited Kingdom H BE fz|2=0\nold = —]\nContact Jo Bloggs racks =\nTof1 =\nwisi g\n20.00 Ke]\n1550 1234 567890 H Next Day\n" GB-AB12CD\n812 - GB - AB1 2CD\nornzia0zs 0922\nAB1 2CD1 5501 2345 6789 0812 8268\n',
    track: '1550 1234 5678 90 H Next Day\nTrack PE Lo Parcel\n',
    track2: '1550 1234 5678 90 H\nTrack P— EL a a am em emu a\n',
    route: '© GB-AB12CD\n812 - GB - AB1 2CD\n07/12/2026 09:23\n',
    code: '(LIBRE RNIN IRE AIR INR IRL IM LIND LIRRRI IL INRIRRL ROME ARI A RID RULIRNN Il\nAB1 2CD1 5501 2345 6789 0812 826F\n',
    address: '1 SAMPLE ROAD\nSAMPLE VILLAGE\nSAMPLETOWN\n\nAB1 2CD\n\nUnited Kingdom\n',
    contact: 'Contact: Jo Bloggs\n',
    parcel: 'Package\n\n10f 1\n\nWeight\n20.00 Kg\n',
    side: 'www.dpd.co.uk\nSender: Account: 000000\nSender LTD\nUnit 1\nSender Manor Farm\nZZ9 9ZZ\nPhone: 00000000000\n',
    ...over,
  }
}
// As dispatchPdf.js leaves the page: no words of its own, the readings in page.dpd, and where its print starts and ends
const dpdPage = (over = {}, index = 0) => {
  const dpd = dpdRead(over)
  return { index, width: 288, height: 432, hasPicture: true, items: [], ocr: dpd.whole, dpd, stamp: { lineY: 125.3, rotated: false, top: 425.7, bottom: 153.3 } }
}

test('DPD bought on Amazon: recognised, Next Day, and read part by part', () => {
  const l = parseLabel(dpdPage())
  assert.equal(l.carrier, 'DPD'); assert.equal(l.service, 'Next Day')
  assert.equal(l.tracking, '15501234567890')            // the 14-digit parcel number, as on HELM's label; no check letter
  assert.equal(l.postcode, 'AB1 2CD')
  assert.equal(l.customer, 'Jo Bloggs')                 // without the Package box beside it
  assert.deepEqual(l.parcel, { no: 1, of: 1 }); assert.equal(l.weightKg, 20)
  assert.deepEqual(l.refs, [])                          // no reference on this label: the order comes from Amazon's slip
  assert.equal(pageKind(dpdPage()), 'label')
})

test('DPD bought on Amazon: two things must say it is DPD, never one', () => {
  assert.equal(isDpdPicture(dpdRead()), true)
  assert.equal(isDpdPicture(dpdRead({ side: '' })), true)                                 // routing line and parcel number
  assert.equal(isDpdPicture(dpdRead({ track: '', track2: '' })), true)                    // DPD's name and routing line
  assert.equal(isDpdPicture(dpdRead({ side: '', track: '', track2: '' })), false)         // routing line alone
  assert.equal(isDpdPicture(dpdRead({ route: '', track: '', track2: '' })), false)        // the name alone
  assert.equal(isDpdPicture(null), false)
})

test('DPD bought on Amazon: only a label showing DPD\'s routing line is looked at again', () => {
  assert.equal(maybeDpdPicture(dpdRead().whole), true)
  // An Evri label, a DHL label and Amazon's own packing slip never are
  assert.equal(maybeDpdPicture('ADRIAN MARSH LIMITED EVRi\nNEXT DAY\nDestination:\nJO BLOGGS\n1 SAMPLE ROAD\nAB1 2CD\nH-08AN-A-000000862-4'), false)
  assert.equal(maybeDpdPicture('DHL eCommerce UK\nShipment No: 12345678901234\nRef: 026-1111111-1111111\nAB1 2CD'), false)
  assert.equal(maybeDpdPicture('Ship To:\nJo Bloggs\nSAMPLETOWN AB1 2CD\nOrder ID: 026-1111111-1111111\nThank you for buying from Sender on Amazon Marketplace.\nGB - AB1 2CD'), false)
})

test('DPD parcel number: read off the Track line, groups run together or not', () => {
  assert.equal(dpdTrackNumber('1550 1234 5678 90 H Next Day'), '15501234567890')
  assert.equal(dpdTrackNumber('1550 1234 567890 H Next Day'), '15501234567890')
  assert.equal(dpdTrackNumber('1550 1234 5678 90H'), '15501234567890')
  assert.equal(dpdTrackNumber('1550 1234 5678 90'), '15501234567890')
  assert.equal(dpdTrackNumber('I55O 1234 S678 9O H'), '15501234567890')                    // look-alike characters put right
  assert.equal(dpdTrackNumber('1550 1234 5678 H'), '')                                    // too short: nothing
  assert.equal(dpdTrackNumber('Track PE Lo Parcel'), '')
})

test('DPD parcel number: the same number again, from the line under the barcode', () => {
  assert.equal(dpdCodeNumber(dpdRead().code, 'AB1 2CD'), '15501234567890')
  assert.equal(dpdCodeNumber('AB1 2CD1 5501 2345 6789 0812 8268', 'AB1 2CD'), '15501234567890')
  assert.equal(dpdCodeNumber('SW1A 1AA1 5501 2345 6789 0812 826F', 'SW1A 1AA'), '15501234567890')     // a longer postcode
  assert.equal(dpdCodeNumber('AB1 2CD1 5501 2345 6789 0812 826F', 'ZZ9 9ZZ'), '')                    // not this label's postcode
  assert.equal(dpdCodeNumber('AB1 2CD1 5501 2345', 'AB1 2CD'), '')
})

test('DPD tracking is only kept when two readings agree', () => {
  // One reading wrong by a digit: the other two still agree
  assert.equal(parseLabel(dpdPage({ track: '1550 1234 5678 99 H Next Day' })).tracking, '15501234567890')
  assert.equal(parseLabel(dpdPage({ code: 'AB1 2CD1 5501 2345 6789 9812 826F' })).tracking, '15501234567890')
  // Only one reading, or three that all differ: no number goes on the record; what was read is kept to one side
  const one = parseLabel(dpdPage({ track2: '', code: '' }))
  assert.equal(one.tracking, ''); assert.equal(one.trackingRead, '15501234567890')
  const three = parseLabel(dpdPage({ track: '1550 1234 5678 91 H', track2: '1550 1234 5678 92 H', code: 'AB1 2CD1 5501 2345 6789 3812 826F' }))
  assert.equal(three.tracking, ''); assert.ok(three.trackingRead)
  assert.equal(three.carrier, 'DPD')                                                     // still a DPD label
})

test('DPD postcode: look-alike characters put right, and the reading most agree on', () => {
  assert.equal(parseLabel(dpdPage({ route: '© GB-AB12CD\n812 - GB - AB1 2CD\n' })).postcode, 'AB1 2CD')
  assert.equal(parseLabel(dpdPage({ route: 'GB - BS16 65Y\n812 - GB - BS16 6SY\n', whole: '', address: 'BS16 6SY\nUnited Kingdom\n', code: '' })).postcode, 'BS16 6SY')
})

test('DPD bought on Amazon, with Amazon\'s packing slip after it: one order, the slip\'s order number, the stamp position kept', () => {
  const slip = { index: 1, width: 288, height: 432, hasPicture: true, items: [], ocr: 'Ship To:\nOrder ID: 026-1111111-1111111', stamp: {},
    amazonSlip: { ref: '026-1111111-1111111', seen: ['026-1111111-1111111'], lines: [{ qty: 2, sku: 'SALT-10KG', asin: 'B000000000' }], sure: true } }
  const { orders } = pairPages([dpdPage(), slip])
  assert.equal(orders.length, 1)
  const l = orders[0].labels[0]
  assert.equal(l.carrier, 'DPD'); assert.equal(l.amazon.ref, '026-1111111-1111111'); assert.equal(l.amazon.slipPage, 1)
  // Where the label's print starts and ends: the stamp goes in the clear paper below the barcode
  assert.equal(l.stamp.top, 425.7); assert.equal(l.stamp.bottom, 153.3)
})

test('DPD bought on Amazon takes up to 30kg, like HELM\'s', () => {
  // The slip here is the one the portal makes from HELM's record of the order (found by the order number on Amazon's slip)
  const slip = (code, name) => ({ amazon: true, from: 'helm', pageIndex: 1, helmOrder: '', channelRef: '026-1111111-1111111', slipId: '', customer: 'Jo Bloggs', postcode: 'AB1 2CD', items: [{ code, name, qty: 1 }] })
  const label = { pageIndex: 0, ...parseLabel(dpdPage()), stamp: {} }
  const weight = (o) => checkOrders([o], [{ item_key: itemKey(o.slip.items), label_name: 'WHITE SALT', parcels: 1 }])[0].problems.filter(p => p.code === 'weight').map(p => p.text)
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-25KG', 'White Salt 25kg'), labels: [label] }), [])
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-31KG', 'White Salt 31kg'), labels: [label] }), ['31kg box on a DPD label — DPD takes up to 30kg'])
})

test('HELM\'s DPD label, Evri and DHL are untouched: nothing is read as an Amazon DPD label without page.dpd', () => {
  const evri = { index: 0, width: 288, height: 432, hasPicture: true, items: [], ocr: 'ADRIAN MARSH LIMITED EVRi\nNEXT DAY\nDestination:\nJO BLOGGS\nAB1 2CD\nH-08AN-A-000000862-4', stamp: {} }
  assert.equal(parseLabel(evri).carrier, 'Evri')
  // The whole-label words of an Amazon DPD label on their own (the closer look failed or was not sure): no carrier, as before
  const unsure = { index: 0, width: 288, height: 432, hasPicture: true, items: [], ocr: dpdRead().whole, stamp: {} }
  assert.equal(parseLabel(unsure).carrier, '')
})
