import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { addFiles, joinPdfFiles, joinedTitle, joinedName, pairPagesByFile, sizeText, isPdf } from '../src/lib/dispatchJoin.js'
import { pairPages } from '../src/lib/dispatch.js'

const pages = JSON.parse(readFileSync(new URL('./fixtures/dispatch_pages.json', import.meta.url), 'utf8'))

// A small PDF: one page per [width, height], each with a word on it
async function pdf(name, sizes, modified = 1) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  sizes.forEach(([w, h], i) => doc.addPage([w, h]).drawText(`${name} page ${i + 1}`, { x: 20, y: h - 40, size: 12, font }))
  return new File([await doc.save()], name, { type: 'application/pdf', lastModified: modified })
}

test('the list: files keep the order they were added, PDFs only, the same file never twice', async () => {
  const a = await pdf('a.pdf', [[288, 432]]); const b = await pdf('b.pdf', [[288, 432]])
  const text = new File(['hello'], 'notes.txt', { type: 'text/plain' })
  let r = addFiles([], [b, text, a])
  assert.deepEqual(r.list.map(f => f.name), ['b.pdf', 'a.pdf']); assert.deepEqual(r.notPdf, ['notes.txt'])
  r = addFiles(r.list, [a, await pdf('c.pdf', [[288, 432]])])
  assert.deepEqual(r.list.map(f => f.name), ['b.pdf', 'a.pdf', 'c.pdf']); assert.deepEqual(r.repeats, ['a.pdf'])
  assert.equal(isPdf({ name: 'LABEL.PDF' }), true); assert.equal(isPdf({ name: 'x', type: 'application/pdf' }), true)
})

test('joined: every page of every file, in order, each page its own size', async () => {
  const files = [await pdf('helm.pdf', [[288, 432], [288, 432]]), await pdf('amazon one.pdf', [[612, 792]]), await pdf('amazon two.pdf', [[612, 792], [288, 432], [300, 500]])]
  const j = await joinPdfFiles(files)
  assert.deepEqual(j.counts, [2, 1, 3]); assert.deepEqual(j.names, ['helm.pdf', 'amazon one.pdf', 'amazon two.pdf'])
  assert.equal(j.file.name, 'helm-and-2-more.pdf'); assert.equal(j.file.type, 'application/pdf')
  const out = await PDFDocument.load(new Uint8Array(await j.file.arrayBuffer()))       // opened as Dispatch opens it to print
  assert.deepEqual(out.getPages().map(p => [p.getWidth(), p.getHeight()]), [[288, 432], [288, 432], [612, 792], [612, 792], [288, 432], [300, 500]])
})

test('a file that cannot be opened stops the upload and is named', async () => {
  const bad = new File(['this is not a pdf'], 'broken label.pdf', { type: 'application/pdf' })
  const ok = await pdf('ok.pdf', [[288, 432]])
  await assert.rejects(() => joinPdfFiles([ok, bad]), /broken label\.pdf/)
})

test('names and sizes', () => {
  const files = [{ name: 'Amazon_label_1.pdf' }, { name: 'x.pdf' }, { name: 'y.pdf' }]
  assert.equal(joinedTitle(files), 'Amazon label 1 + 2 more'); assert.equal(joinedName(files), 'Amazon_label_1-and-2-more.pdf')
  assert.equal(sizeText(340 * 1024), '340 KB'); assert.equal(sizeText(1.25 * 1048576), '1.3 MB'); assert.equal(sizeText(10), '1 KB')
})

test('one file, or counts that do not add up: paired exactly as before', () => {
  const one = [{ ...pages.helmSlip, index: 0 }, { ...pages.helmEvri, index: 1 }]
  assert.deepEqual(pairPagesByFile(one, undefined, pairPages), pairPages(one))
  assert.deepEqual(pairPagesByFile(one, [2], pairPages), pairPages(one))
  assert.deepEqual(pairPagesByFile(one, [1, 5], pairPages), pairPages(one))
})

test('two files in different orders: each label stays with its own slip', () => {
  // File 1: slip, then its label. File 2: label, then its slip. Joined: pages 0-3.
  const joined = [{ ...pages.helmSlip, index: 0 }, { ...pages.helmEvri, index: 1 }, { ...pages.helmEvri, index: 2 }, { ...pages.helmSlip, index: 3 }]
  const { orders } = pairPagesByFile(joined, [2, 2], pairPages)
  assert.equal(orders.length, 2)
  assert.deepEqual(orders.map(o => [o.slip?.pageIndex, o.labels.map(l => l.pageIndex)]), [[0, [1]], [3, [2]]])
  // Paired as one glued file, the second label would go to the first slip and the second slip would have none
  const glued = pairPages(joined).orders
  assert.deepEqual(glued.map(o => [o.slip?.pageIndex, o.labels.map(l => l.pageIndex)]), [[0, [1, 2]], [3, []]])
})

test('labels with no slip in one file, a HELM file in the next: none borrows the other file\'s slip', () => {
  const joined = [{ ...pages.helmEvri, index: 0 }, { ...pages.helmEvri, index: 1 }, { ...pages.helmSlip, index: 2 }, { ...pages.helmEvri, index: 3 }]
  const { orders } = pairPagesByFile(joined, [1, 1, 2], pairPages)
  assert.deepEqual(orders.map(o => [o.slip?.pageIndex ?? null, o.labels.map(l => l.pageIndex)]), [[null, [0]], [null, [1]], [2, [3]]])
})
