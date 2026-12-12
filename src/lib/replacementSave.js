/**
 * A replacement label has just been saved in Dispatch (v2.112.1).
 *
 * Every label in the upload is marked as a replacement for the original order, and whoever started the upload (a
 * replacement request in Cases & Refunds) is told, so the request records its label. This runs after BOTH saves: the
 * automatic one, and the one on Dispatch's review screen. Until v2.112.1 only the automatic save did it. A replacement
 * label that needed a look in Dispatch first (most labels made in HELM, which come with a packing slip) went in as an
 * ordinary label, and its request kept asking for the label (RP-0012, 28 Nov 2026).
 *
 * `mark(uploadId, originalRef, note)` is passed in so this can be tested without the database.
 * Never throws: the labels are already saved, and a request can still be linked by hand.
 * @returns {Promise<boolean>} true when the upload was a replacement
 */
export async function replacementSavedWith(mark, job, result) {
  const ma = job?.meta?.manualAll
  if (!ma?.originalRef || !result) return false
  const uploads = (result.uploads && result.uploads.length ? result.uploads : [result.upload]).filter(u => u?.id)
  for (const u of uploads) {
    try { await mark(u.id, ma.originalRef, ma.note) } catch { /* the label is saved; marking can be redone */ }
  }
  try { await job.meta.onSaved?.(result) } catch { /* the label is saved and marked */ }
  return true
}
