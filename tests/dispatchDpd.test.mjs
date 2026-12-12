import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseLabel, pageKind, pairPages, isDpdLabel, inkBand, sortKey, checkOrders, itemKey } from '../src/lib/dispatch.js'

const fx = JSON.parse(readFileSync(new URL('./fixtures/dispatch_pages.json', import.meta.url), 'utf8'))

// DPD's label as HELM prints it on a 6x4 page (288 x 432 points): the same words in the same places as the test label
// of 26 Nov 2026, with made-up names, address and numbers.
const it = (x, y, str, h = 6, w = str.length * h * 0.5) => ({ str, x, y, w, h, font: 'f1' })
function dpdPage({ index = 0, name = 'JO BLOGGS', postcode = 'AB1 2CD', consignment = '1234567890', ref = 'SH-TEST1234', info = '', service = 'NEXT DAY', packages = '1 of 1', kg = '15 kg', track = ['1550', '1234 5678 90E'] } = {}) {
  const items = [
    it(7, 338, name, 9), it(7, 330, '1 SAMPLE ROAD', 9), it(7, 322, 'SAMPLE VILLAGE', 9), it(7, 313, 'SAMPLETOWN', 9),
    it(7, 297, postcode, 9), it(70, 297, 'United Kingdom', 9),
    it(7, 288, 'Contact'), it(7, 277, 'Info'), it(7, 265, 'Consignment'), it(7, 259, 'Ref'),
    it(48, 288, name), it(48, 265, consignment), it(48, 259, ref),
    it(215, 334, 'Packages'), it(215, 316, 'Total Weight'), it(215, 324, packages, 10), it(216, 306, kg, 10),
    it(148, 288, 'Sender'), it(148, 282, 'SENDER LIMITED'), it(148, 276, 'UNIT 1 WAREHOUSE, SENDER MANOR'), it(148, 269, 'SENDER VILLAGE'),
    it(148, 263, 'SENDERTOWN'), it(148, 256, 'SENDERSHIRE'), it(148, 249, 'ZZ9 9ZZ'), it(182, 246, 'Phone:00000000000'), it(188, 288, 'Account:000000'),
    it(8, 222, 'Track'), it(262, 222, 'Service'), it(7, 229, track[0], 16), it(55, 232, track[1], 12),
    it(99, 169, '26/11/26 12:38 WEB 1.52.1', 7), it(66, 84, `0${postcode}1 5501 2345 6789 0812 8261`, 9),
    it(213, 230, service, 15), it(100, 181, `812-GB-${postcode}`, 10), it(11, 174, 'LOCAL', 22), it(225, 174, '0235', 22), it(47, 193, `GB-${postcode}`, 34),
  ]
  if (info) items.push(it(48, 277, info))
  return { index, width: 288, height: 432, hasPicture: true, items, ocr: '', stamp: { lineY: 120, rotated: false } }
}

test('DPD label: recognised, and read by position', () => {
  const page = dpdPage()
  assert.equal(pageKind(page), 'label')
  const l = parseLabel(page)
  assert.equal(l.carrier, 'DPD'); assert.equal(l.service, 'Next Day')
  assert.equal(l.tracking, '15501234567890', 'the 14-digit parcel number beside "Track", without its check letter')
  assert.equal(l.consignment, '1234567890', 'what HELM records: the parcel number without its first four digits')
  assert.equal(l.ref, 'SH-TEST1234'); assert.deepEqual(l.refs, ['SH-TEST1234'])
  assert.equal(l.postcode, 'AB1 2CD'); assert.equal(l.customer, 'JO BLOGGS')
  assert.deepEqual(l.parcel, { no: 1, of: 1 }); assert.equal(l.weightKg, 15)
  assert.equal(l.itemHint, undefined, 'an empty Info box is not mistaken for the Sender block beside it')
})

test('DPD label: a parcel to the sender\'s own postcode still reads the delivery postcode', () => {
  assert.equal(parseLabel(dpdPage({ postcode: 'ZZ9 9ZZ' })).postcode, 'ZZ9 9ZZ')
})

test('DPD label: always Next Day; second parcel of two; what is in it, if HELM writes it in Info', () => {
  const l = parseLabel(dpdPage({ service: 'TWO DAY', packages: '2 of 2', kg: '7.5 kg', info: '2xPEACOC-SALT-WHITE-' }))
  assert.equal(l.service, 'Next Day'); assert.deepEqual(l.parcel, { no: 2, of: 2 }); assert.equal(l.weightKg, 7.5)
  assert.deepEqual(l.itemHint, { qty: 2, prefix: 'PEACOC-SALT-WHITE-' })
  assert.deepEqual(parseLabel(dpdPage({ info: 'MULTI_ITEM_ORDER' })).itemHint, { multi: true })
})

test('Evri and DHL labels are read exactly as before, and are never taken for DPD', () => {
  for (const k of ['evri', 'helmEvri', 'numericEvri']) assert.equal(parseLabel(fx[k]).carrier, 'Evri', k)
  for (const k of ['dhlOcr', 'dhlShOcr']) assert.equal(parseLabel({ items: [], ocr: fx[k] }).carrier, 'DHL', k)
  // An Evri label addressed to DPD's own depot (the parcel of sample labels, 1 Dec 2026) is still an Evri label
  assert.equal(isDpdLabel('ADRIAN MARSH LIMITED\nNDAY POD\nDESTINATION\nD P D GROUP UK LTD\nC-ROUND 2300\nREFERENCE 1 SH-F6E79146'), false)
  assert.equal(isDpdLabel('CONSIGNMENT 123\nSHIPMENT NO 60120262962422\nTOTAL WEIGHT'), false)
})

test('DPD label: where its own label sits on the page is kept for the stamp', () => {
  const band = inkBand(dpdPage())
  assert.equal(band.top, 347); assert.equal(band.bottom, 84)
  const { orders } = pairPages([dpdPage({ index: 0 })])
  assert.deepEqual(orders[0].labels[0].stamp, { lineY: 120, rotated: false, top: 347, bottom: 84 })
  assert.equal(inkBand({ items: [] }), null)
  // an Evri label's stamp details are untouched
  assert.deepEqual(pairPages([{ ...fx.helmSlip, index: 0 }, { ...fx.helmEvri, index: 1 }]).orders[0].labels[0].stamp, fx.helmEvri.stamp || {})
})

test('DPD label with its HELM packing slip: paired, matched by the slip number, no carrier to ask about', () => {
  const slip = { ...fx.helmSlip, index: 0 }
  const slipId = (pairPages([slip, { ...fx.helmEvri, index: 1 }]).orders[0].slip.slipId)
  const pc = pairPages([slip, { ...fx.helmEvri, index: 1 }]).orders[0].slip.postcode
  const { orders } = pairPages([slip, dpdPage({ index: 1, ref: slipId || 'SH-TEST1234', postcode: pc || 'AB1 2CD' })])
  assert.equal(orders.length, 1); assert.equal(orders[0].labels.length, 1)
  assert.equal(orders[0].labels[0].carrier, 'DPD')
  const [checked] = checkOrders(orders, [])
  assert.ok(!checked.problems.some(p => /carrier/i.test(p.text) || p.code === 'carrier'), JSON.stringify(checked.problems))
})

test('DPD tracking: the parcel number, never the barcode\'s digits; the consignment number only if it cannot be read', () => {
  // the barcode line also has groups of four digits: the one ending in the consignment number is the parcel number
  assert.equal(parseLabel(dpdPage({ consignment: '5550001112', track: ['1550', '5550 0011 12K'] })).tracking, '15505550001112')
  // parcel number unreadable: fall back to the consignment number, which still finds the parcel
  const l = parseLabel(dpdPage({ track: ['15S0', '12E4 5678 90E'] }))
  assert.equal(l.tracking, '1234567890')
  // second parcel of a consignment has its own parcel number, which does not end in the consignment number
  const two = parseLabel({ ...dpdPage(), items: dpdPage().items.filter(i => i.str !== '1234567890') })
  assert.equal(two.consignment, undefined); assert.equal(two.tracking, '15501234567890')
})

test('DPD takes up to 30kg: a 25kg box goes through, only over 30kg is held; Evri and the 25kg limit are as before', () => {
  const slip = (code, name, qty = 1) => ({ pageIndex: 0, helmOrder: 'OR-AAAA1111', channelRef: '204-1111111-1111111', slipId: 'SH-TEST1234', customer: 'JO BLOGGS', postcode: 'AB1 2CD', items: [{ code, name, qty }] })
  const label = { pageIndex: 1, ...parseLabel(dpdPage()), stamp: {} }
  const weight = (o) => checkOrders([o], [{ item_key: itemKey(o.slip.items), label_name: 'WHITE SALT', parcels: 1 }])[0].problems.filter(p => p.code === 'weight').map(p => p.text)
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-25KG', 'White Salt 25kg'), labels: [label] }), [])
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-30KG', 'White Salt 30kg'), labels: [label] }), [])
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-31KG', 'White Salt 31kg'), labels: [label] }), ['31kg box on a DPD label — DPD takes up to 30kg'])
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-15KG', 'White Salt 15kg'), labels: [label] }), [])
  // The other carriers: exactly as before
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-15KG', 'White Salt 15kg'), labels: [{ ...label, carrier: 'Evri' }] }), ['15kg box on an Evri label — Evri is for under 15kg'])
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-25KG', 'White Salt 25kg'), labels: [{ ...label, carrier: 'DHL' }] }), [])
  assert.deepEqual(weight({ slip: slip('SALT-WHITE-30KG', 'White Salt 30kg'), labels: [{ ...label, carrier: 'DHL' }] }), ['A box would weigh 30kg — over the 25kg limit'])
})

test('DPD groups print after Evri and DHL', () => {
  const k = (carrier, service) => sortKey({ carrier, service, label_name: 'X' })
  assert.ok(k('Evri', 'Next Day') < k('DHL', 'Next Day')); assert.ok(k('DHL', 'Next Day') < k('DPD', 'Next Day'))
  assert.ok(k('DPD', 'Next Day') < k('Parcelforce', 'Next Day'))
})
