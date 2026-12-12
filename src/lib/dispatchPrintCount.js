/**
 * The totals printed on a group's header page and in each label's "12 of 79" (v2.112.2).
 *
 * The labels are fetched fresh when Print is pressed, but the group's totals used to come from whatever the screen had
 * loaded. If a held label was released into the group a few seconds earlier (by someone else, on another screen), the
 * new label printed with its true number against the old total: "79 of 78", under a header saying 78 (30 Nov 2026).
 *
 * A group's totals only ever go up (labels released from hold join the end; a cancelled label keeps its number), so the
 * right total is the highest of: what the screen had, what the database says now, and the highest label number fetched.
 *
 * @param {object} batch   the group as the screen has it
 * @param {object} [fresh] the same group read from the database just now ({ label_count, order_count }), if it could be
 * @param {Array}  labels  every label just fetched (any group; cancelled ones included)
 * @returns {object} the group, with label_count and order_count to print
 */
export function printCounts(batch, fresh, labels = []) {
  const n = v => Math.max(0, Math.floor(Number(v) || 0))
  const topSeq = (labels || []).reduce((m, l) => (l && l.batch_id === batch.id ? Math.max(m, n(l.seq)) : m), 0)
  return {
    ...batch,
    label_count: Math.max(n(batch.label_count), n(fresh?.label_count), topSeq),
    order_count: Math.max(n(batch.order_count), n(fresh?.order_count)),
  }
}
