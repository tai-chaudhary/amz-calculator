import test from 'node:test'
import assert from 'node:assert/strict'
import { documentPack, packLineFields } from '../src/lib/packaging.js'

// Products as the portal holds them on 26 Nov 2026 (PO-HI-20261126-001, Regal Wholesale)
const threeRolls = { id: 'a', name: 'Plenty Ultrasorb Kitchen Towel 3 Rolls', data: { costPrice: '3.87', supplierName: 'Regal Wholesale', supplierSku: '11164' } }
const twoRolls = { id: 'b', name: 'Plenty Ultrasorb Kitchen Towel 2 Rolls', data: { costPrice: '2.2000', packUnits: 6, packPrice: 13.2, supplierName: 'Regal Wholesale', supplierSku: '11163',
  suppliers: [{ name: 'Regal Wholesale', packUnits: 6, packPrice: 13.2, lastPackPrice: 13.2, costPrice: 2.2, lastPrice: 2.2, supplierSku: '11163' }] } }
const airpure = { id: 'c', name: 'Airpure Freshmatic Refill Citrus Zing 250ml', data: { costPrice: '0.69', supplierName: 'Pound Wholesale' } }

test('the pack size on the document is used, and the line carries it', () => {
  const pack = documentPack({ sku: '11164', qty: 60, unitCost: 15.49, packUnits: 4 }, threeRolls, 'Regal Wholesale')
  assert.deepEqual(pack, { packUnits: 4, from: 'document' })
  const f = packLineFields(threeRolls, pack.packUnits)
  assert.equal(f.line_note, 'Pack of 4')
  assert.equal(f.data.packUnits, 4)
  assert.equal(f.data.fromDocument, true)
  assert.equal(f.data.systemCost, 15.48)          // 4 x £3.87: what a case should cost, to compare with the £15.49 read
  assert.ok(Math.abs(15.49 / f.data.packUnits - 3.8725) < 1e-9)
})

test('no pack size on the document: the case this supplier is known to sell is used when the price is a case price', () => {
  assert.deepEqual(documentPack({ qty: 60, unitCost: 13.2 }, twoRolls, 'Regal Wholesale'), { packUnits: 6, from: 'known' })
  assert.deepEqual(documentPack({ qty: 60, unitCost: 13.2 }, twoRolls, 'REGAL WHOLESALE LTD'), documentPack({ qty: 60, unitCost: 13.2 }, twoRolls, 'REGAL WHOLESALE LTD'))
})

test('a document that prices one unit is left as one unit, even where a case is known', () => {
  assert.deepEqual(documentPack({ qty: 360, unitCost: 2.25 }, twoRolls, 'Regal Wholesale'), { packUnits: 1, from: null })
})

test('nothing is guessed: no pack on the document and none known means 1', () => {
  assert.deepEqual(documentPack({ qty: 51, unitCost: 8.16 }, airpure, 'Regal Wholesale'), { packUnits: 1, from: null })
  assert.deepEqual(documentPack({ qty: 60, unitCost: 15.49 }, threeRolls, 'Regal Wholesale'), { packUnits: 1, from: null })
  assert.deepEqual(documentPack({ qty: 5, unitCost: 9 }, null, 'Regal Wholesale'), { packUnits: 1, from: null })
})

test('a line with no pack carries no pack fields', () => {
  const f = packLineFields(airpure, 1)
  assert.equal(f.line_note, undefined)
  assert.equal('packUnits' in f.data, false)
  assert.equal(f.data.systemCost, 0.69)
  assert.equal(packLineFields(null, 12).data.systemCost, null)
})
