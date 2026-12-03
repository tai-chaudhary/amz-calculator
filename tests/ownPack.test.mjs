import test from 'node:test'
import assert from 'node:assert/strict'
import { ownPack, startQty, packOf } from '../src/lib/inventory.js'

test('a product that is itself a pack is known from its name', () => {
  assert.deepEqual(ownPack('Plenty Ultrasorb Kitchen Towel 4 Rolls Family Pack'), { n: 4, word: 'rolls' })
  assert.deepEqual(ownPack('Plenty Ultrasorb Kitchen Towel 3 Rolls - 80 Sheets per Roll'), { n: 3, word: 'rolls' })
  assert.deepEqual(ownPack('Plenty FlexiSheets Kitchen Roll 2 Rolls'), { n: 2, word: 'rolls' })
  assert.deepEqual(ownPack('Scola Chubbie Paint Markers 8PK'), { n: 8, word: '' })
  assert.deepEqual(ownPack('Scola Artmix Poster Paint Assorted Colours 12 X 600ML'), { n: 12, word: '' })
  assert.deepEqual(ownPack('Something Pack of 6'), { n: 6, word: '' })
  assert.deepEqual(ownPack('HARPIC HYGENIC STICKER CITRUS - TOILET 4x12g'), { n: 4, word: '' })
  assert.deepEqual(ownPack('TidyZ Degradable Pocket Pack Doggy Bags 4 x 25'), { n: 4, word: '' })
  assert.deepEqual(ownPack('151 Wardrobe Dehumidifier 180g 3 Pack'), { n: 3, word: '' })
  assert.deepEqual(ownPack('Aveeno Daily Moisturising Gift Set 3 Pieces'), { n: 3, word: 'pieces' })
})

test('a single item is not a pack', () => {
  for (const name of ['Plenty Ultrasorb Kitchen Towel 1 Roll', 'Peacock White De-Icing Salt 15kg', 'Pyrex Glass Measuring Jug 500ML',
    'TidyZ Nappy Bags 100 Count', 'Sanmex Fly & Wasp Killer 300ml', 'Scola Air Dry Clay Stone 12.5KG', 'Zoflora Disinfectant Mandarin & Lime 250ML', '',
    'Pyrex Magic Metal Baking Tray 35 x 26cm', 'Woven polypropylene sacks 9 x 12 inches', 'TidyZ Extra Strong Refuse Sacks 50L 80 Pack'])
    assert.equal(ownPack(name), null, name)
})

test('the starting number: the slip\'s pack size, allowing for a product that is itself a pack', () => {
  // 3 Dec 2026: slip "Plenty Ultrasorb 4pk" + our 4-roll pack was started (and verified) at 4. It is 1.
  assert.equal(startQty(packOf('PLenty-Ultrasorb-4pk', 'Plenty Ultrasorb 4pk'), 'Plenty Ultrasorb Kitchen Towel 4 Rolls Family Pack'), 1)
  assert.equal(startQty(6, 'Plenty FlexiSheets Kitchen Roll 2 Rolls'), 3, 'a 6-pack from 2-roll packs')
  assert.equal(startQty(3, 'Sanmex Fly & Wasp Killer 300ml'), 3, 'three single items: unchanged')
  assert.equal(startQty(2, 'Plenty Ultrasorb Kitchen Towel 4 Rolls Family Pack'), 2, 'does not go in exactly: left as the slip says')
  assert.equal(startQty(1, 'Plenty Ultrasorb Kitchen Towel 4 Rolls Family Pack'), 1)
  assert.equal(startQty(undefined, 'Anything'), 1)
})
