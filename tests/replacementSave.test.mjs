import test from 'node:test'
import assert from 'node:assert/strict'
import { replacementSavedWith } from '../src/lib/replacementSave.js'

const job = (over = {}) => ({ meta: { title: 'Replacement RP-0012 for 204-0000000-0000000', manualAll: { items: [{ code: 'SALT-15KG', qty: 1 }], note: 'Replacement RP-0012 for 204-0000000-0000000', originalRef: '204-0000000-0000000' }, ...over } })

test('a replacement saved from either route marks every upload and tells the request once', async () => {
  const marked = []; const told = []
  const result = { upload: { id: 'u1', code: 'B12' }, uploads: [{ id: 'u1', code: 'B12' }, { id: 'u2', code: 'B13' }] }
  const was = await replacementSavedWith(async (...a) => marked.push(a), job({ onSaved: async r => told.push(r) }), result)
  assert.equal(was, true)
  assert.deepEqual(marked, [['u1', '204-0000000-0000000', 'Replacement RP-0012 for 204-0000000-0000000'], ['u2', '204-0000000-0000000', 'Replacement RP-0012 for 204-0000000-0000000']])
  assert.deepEqual(told, [result])
})

test('one upload and no list of uploads: that upload is marked', async () => {
  const marked = []
  assert.equal(await replacementSavedWith(async (id) => marked.push(id), job(), { upload: { id: 'u9', code: 'B3' } }), true)
  assert.deepEqual(marked, ['u9'])
})

test('an ordinary upload is left alone: nothing marked, nobody told', async () => {
  let calls = 0
  const ordinary = { meta: { title: 'Morning labels', onSaved: () => { calls++ } } }
  assert.equal(await replacementSavedWith(async () => { calls++ }, ordinary, { upload: { id: 'u1' } }), false)
  assert.equal(await replacementSavedWith(async () => { calls++ }, null, { upload: { id: 'u1' } }), false)
  assert.equal(await replacementSavedWith(async () => { calls++ }, job(), null), false)
  assert.equal(calls, 0)
})

test('a failure to mark or to record never throws, and the request is still told', async () => {
  const told = []
  const was = await replacementSavedWith(async () => { throw new Error('no network') }, job({ onSaved: async r => { told.push(r); throw new Error('could not save') } }), { upload: { id: 'u1' } })
  assert.equal(was, true)
  assert.equal(told.length, 1)
})
