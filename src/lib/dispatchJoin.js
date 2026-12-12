/**
 * Several label files uploaded as ONE batch (v2.113.0).
 *
 * Labels made one at a time (bought on Amazon when HELM's label is wrong, say) used to be uploaded one file at a time,
 * and every file became a batch of its own for the team to print. Here the files are put together, in the order they
 * were added, into one PDF, and that PDF goes through Dispatch exactly as a single file does: read, checked, saved and
 * printed by the same code. Nothing about a single file changes.
 *
 * One thing is different from simply gluing pages together: each file's pages are still paired file by file
 * (`pairPagesByFile`). HELM puts labels before their slip in one file and after it in another, and that is worked out
 * per file. Pairing the glued pages as one would give a label to the wrong slip wherever two files differ.
 */

export const isPdf = f => /\.pdf$/i.test(f?.name || '') || f?.type === 'application/pdf'

const fileKey = f => `${f.name}|${f.size}|${f.lastModified || 0}`

/** Adds files to the list, in order: PDFs only, the same file never twice. → { list, repeats: [names], notPdf: [names] } */
export function addFiles(list, incoming) {
  const out = [...(list || [])]
  const seen = new Set(out.map(fileKey))
  const repeats = []; const notPdf = []
  for (const f of [...(incoming || [])]) {
    if (!isPdf(f)) { notPdf.push(f.name); continue }
    if (seen.has(fileKey(f))) { repeats.push(f.name); continue }
    seen.add(fileKey(f)); out.push(f)
  }
  return { list: out, repeats, notPdf }
}

const base = name => String(name || 'labels').replace(/\.pdf$/i, '')

/** The pick list name when none is typed: "Amazon label 1 + 4 more" */
export const joinedTitle = files => `${base(files[0]?.name).replace(/[_]+/g, ' ').trim().slice(0, 44)} + ${files.length - 1} more`

/** The stored file's name: "Amazon-label-1-and-4-more.pdf" */
export const joinedName = files => `${base(files[0]?.name).slice(0, 50)}-and-${files.length - 1}-more.pdf`

/** "1.2 MB" / "340 KB" */
export const sizeText = bytes => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((bytes || 0) / 1024))} KB`)

/**
 * The files as one PDF, pages in the order the files were given.
 * → { file, counts: [pages in each file], names }. Throws, naming the file, if one cannot be opened; nothing is uploaded.
 * A file is opened the same way Dispatch opens it to print, so one that joins here will print.
 */
export async function joinPdfFiles(files) {
  const { PDFDocument } = await import('pdf-lib')
  const out = await PDFDocument.create()
  const counts = []
  for (const f of files) {
    let src
    try { src = await PDFDocument.load(new Uint8Array(await f.arrayBuffer())) }
    catch { throw new Error(`Couldn't open "${f.name}". Take it out of the list, or upload it on its own.`) }
    const n = src.getPageCount()
    if (!n) throw new Error(`"${f.name}" has no pages. Take it out of the list.`)
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p)
    counts.push(n)
  }
  const bytes = await out.save()
  return { file: new File([bytes], joinedName(files), { type: 'application/pdf' }), counts, names: files.map(f => f.name) }
}

/**
 * Pages → orders, one file at a time. `counts` is how many pages each joined file had; `pair` is Dispatch's own
 * pairPages. With no counts (a single file), or counts that don't add up to the pages read, it is exactly pair(pages).
 */
export function pairPagesByFile(pages, counts, pair) {
  const total = (counts || []).reduce((s, n) => s + n, 0)
  if (!counts || counts.length < 2 || total !== pages.length) return pair(pages)
  const orders = []; let skipped = 0; let at = 0; let first
  for (const n of counts) {
    const r = pair(pages.slice(at, at + n))
    if (first === undefined) first = r.slipFirst
    orders.push(...r.orders); skipped += r.skipped || 0; at += n
  }
  return { orders, slipFirst: first, skipped }
}
