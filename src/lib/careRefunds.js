/**
 * Refund requests: approving IS refunding (v2.116.0; the owner, 3 Dec 2026: "approved should automatically mean
 * refunded: the approval only happens when the refund has been processed").
 *
 * A request used to take two presses, Approve and then Mark refunded. Operations pressed them 48 seconds apart on
 * average, and never one without the other. Now one press takes a request from "requested" straight to "paid".
 * The database allows it for admins only (migration 151), and an Off Shore refund's stock goes back on that press.
 */
const money = (v) => `£${(Number(v) || 0).toFixed(2)}`
const shortDay = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** What stops a request being approved, or null. `on` is the day it was refunded (YYYY-MM-DD), never after today. */
export function approveProblem({ kind, paid, on, today }) {
  if (kind !== 'none' && !(Number(paid) > 0)) return 'Enter the amount refunded'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(on || ''))) return 'Choose the day it was refunded'
  if (today && on > today) return 'The refund day cannot be after today'
  return null
}

/**
 * The change to save, and its history line, when an admin approves a request.
 *   r: the request · paid: the amount typed · on: the day refunded · mref: marketplace reference · note · by · now/today
 * A request to give no refund (kind 'none') is approved at £0.
 */
export function approveRefund({ r, paid, on, mref = '', note = '', by, now = new Date().toISOString(), today }) {
  const none = r?.kind === 'none'
  const amount = none ? 0 : Math.round(Number(paid) * 100) / 100
  const ref = String(mref || '').trim(), why = String(note || '').trim()
  const earlier = today && on && on !== today
  const patch = {
    status: 'paid', decided_by: by || null, decided_at: now, decision_note: why || null,
    paid_amount: amount, paid_at: earlier ? `${on}T12:00:00.000Z` : now, paid_by: by || null, marketplace_ref: ref || null,
  }
  const what = (none ? 'Approved — no refund' : `Approved — refunded ${money(amount)}${earlier ? ` on ${shortDay(on)}` : ''}${ref ? ` (${ref})` : ''}`) + (why ? ` — ${why}` : '')
  return { patch, what }
}
